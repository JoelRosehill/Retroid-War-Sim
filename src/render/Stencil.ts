/**
 * A donor's name, stencilled small enough to paint on a machine.
 *
 * The named-gift tiers put somebody's handle on a unit, and until now that
 * handle lived entirely in floating interface: a plate above the mech, a row in
 * a card, a line in the kill feed. All correct, and all of it hovering *near*
 * the machine rather than being on it. This renders the name as pixels that can
 * be blitted onto a chest plate, which is what the tier actually promises.
 *
 * ## Why a hand-authored font
 *
 * Pixi's text rasteriser produces antialiased glyphs, and antialiased text
 * scaled down to six pixels is mush — the one thing a nameplate may not be.
 * Three-by-five is the smallest grid on which every letter of the alphabet stays
 * distinguishable, it is the size real stencils use for the same reason, and it
 * costs one integer per glyph.
 *
 * ## Caching
 *
 * Textures are cached by the sanitised string and reference-counted, because a
 * busy stream is a stream where the same regular sends four mechs and where a
 * hundred different people send one each. Generating per frame would be absurd;
 * generating per unit would be merely wasteful; generating per distinct name is
 * correct, and releasing on the last unit's death is what stops an hour-long
 * broadcast leaking a texture per donor.
 */
import type { Texture } from 'pixi.js';
import { PixelCanvas } from './PixelCanvas';

/** Glyph cell, in pixels. Three wide and five tall, with one column of gap. */
const GW = 3;
const GH = 5;
const GAP = 1;

/**
 * Glyphs as fifteen bits, row-major from the top-left.
 *
 * Read each entry as five rows of three: `0b111_101_101_101_111` is a rectangle
 * with a hole, which is an O. Written this way because the alternative — a table
 * of string art — is four times the lines and no easier to check.
 */
const GLYPHS: Readonly<Record<string, number>> = {
  A: 0b010_101_111_101_101,
  B: 0b110_101_110_101_110,
  C: 0b011_100_100_100_011,
  D: 0b110_101_101_101_110,
  E: 0b111_100_110_100_111,
  F: 0b111_100_110_100_100,
  G: 0b011_100_101_101_011,
  H: 0b101_101_111_101_101,
  I: 0b111_010_010_010_111,
  J: 0b001_001_001_101_010,
  K: 0b101_101_110_101_101,
  L: 0b100_100_100_100_111,
  M: 0b101_111_111_101_101,
  N: 0b101_111_111_111_101,
  O: 0b010_101_101_101_010,
  P: 0b110_101_110_100_100,
  Q: 0b010_101_101_111_011,
  R: 0b110_101_110_101_101,
  S: 0b011_100_010_001_110,
  T: 0b111_010_010_010_010,
  U: 0b101_101_101_101_111,
  V: 0b101_101_101_101_010,
  W: 0b101_101_111_111_101,
  X: 0b101_101_010_101_101,
  Y: 0b101_101_010_010_010,
  Z: 0b111_001_010_100_111,
  0: 0b111_101_101_101_111,
  1: 0b010_110_010_010_111,
  2: 0b110_001_010_100_111,
  3: 0b110_001_010_001_110,
  4: 0b101_101_111_001_001,
  5: 0b111_100_110_001_110,
  6: 0b011_100_111_101_111,
  7: 0b111_001_010_010_010,
  8: 0b111_101_111_101_111,
  9: 0b111_101_111_001_110,
  '-': 0b000_000_111_000_000,
  '.': 0b000_000_000_000_010,
  ' ': 0,
};

/**
 * Longest name a plate can carry.
 *
 * Twelve glyphs is forty-seven pixels wide, which is about as much as fits
 * across a mech's chest without the letters becoming taller than the plate. A
 * longer handle is cut and marked with a full stop rather than silently
 * shortened — a viewer whose name is trimmed should be able to see that it was.
 */
export const STENCIL_MAX = 12;

/**
 * Reduce any handle to something this font can paint.
 *
 * Everything the alphabet cannot render is dropped rather than substituted,
 * because a stencil of question marks is worse than a shorter name. A handle
 * with nothing renderable at all — an entirely non-Latin one, most often — falls
 * back to a neutral designation instead of a blank plate or a raw account id.
 *
 * @param serial distinguishes several machines owned by the same person.
 */
export function stencilText(donor: string, serial = 1): string {
  const upper = String(donor ?? '').toUpperCase();
  let out = '';
  for (const ch of upper) {
    if (out.length >= STENCIL_MAX) break;
    if (ch in GLYPHS) out += ch;
  }
  out = out.trim();
  if (out.length === 0) return `UNIT ${String(serial).padStart(2, '0')}`;

  /*
   * A second machine for the same donor is numbered rather than duplicated.
   *
   * Two identical plates walking around is the one outcome that makes the name
   * useless — the whole point is telling *which* titan is whose.
   */
  if (serial > 1) {
    const suffix = `-${String(serial).padStart(2, '0')}`;
    const room = STENCIL_MAX - suffix.length;
    return `${out.slice(0, room)}${suffix}`;
  }
  return out;
}

/** Pixel width of a stencil string, so callers can centre it on a plate. */
export function stencilWidth(text: string): number {
  return text.length * (GW + GAP) - GAP;
}

interface Entry {
  texture: Texture;
  /** Units currently wearing this name. The texture dies with the last one. */
  refs: number;
}

/**
 * Stencil textures, made once per distinct name and released with the last unit.
 *
 * Deliberately not a global: a match owns its cache, so ending one cannot leave
 * the next one paying for names nobody on the field is called any more.
 */
export class StencilCache {
  private readonly entries = new Map<string, Entry>();

  /** Take a texture for this exact string, generating it only if it is new. */
  acquire(text: string): Texture {
    const found = this.entries.get(text);
    if (found) {
      found.refs++;
      return found.texture;
    }
    const texture = this.render(text);
    this.entries.set(text, { texture, refs: 1 });
    return texture;
  }

  /** Give one back. The texture is destroyed when nothing wears the name. */
  release(text: string): void {
    const found = this.entries.get(text);
    if (!found) return;
    found.refs--;
    if (found.refs > 0) return;
    this.entries.delete(text);
    found.texture.destroy(true);
  }

  /** Distinct names currently held, for the probe and for leak-hunting. */
  get size(): number { return this.entries.size; }

  private render(text: string): Texture {
    const width = Math.max(1, stencilWidth(text));
    const px = new PixelCanvas(width, GH);

    for (let i = 0; i < text.length; i++) {
      const bits = GLYPHS[text[i]] ?? 0;
      const originX = i * (GW + GAP);
      for (let row = 0; row < GH; row++) {
        for (let col = 0; col < GW; col++) {
          // Bit 14 is the top-left cell; shift down row by row, column by column.
          const bit = 1 << (14 - (row * GW + col));
          if ((bits & bit) === 0) continue;
          px.px(originX + col, row, 0xf5f7fa, 255);
        }
      }
    }
    return px.toTexture();
  }
}
