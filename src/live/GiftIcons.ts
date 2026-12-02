/**
 * Icons for the gift legend.
 *
 * ## Why these are drawn rather than downloaded
 *
 * TikTok's gift images are TikTok's artwork. Pulling them off their CDN and
 * shipping them inside this build is a copyright question rather than a technical
 * one, and not one a build step should answer quietly — so the default icons are
 * drawn here, in the project's own palette, at the same 16-pixel scale as
 * everything else on screen.
 *
 * If you want the official art, drop the real files into `public/gifts/` named
 * after the gift — `public/gifts/rose.png`, `galaxy.png`, and so on — and they are
 * used automatically in place of these. That keeps the decision, and the licence
 * for it, with whoever runs the stream.
 */
import { Graphics, Texture, Assets, type Renderer } from 'pixi.js';

/** Pixel size the icons are drawn and displayed at. */
export const ICON_SIZE = 32;

type Draw = (g: Graphics) => void;

/*
 * Each icon is built from flat blocks on a 32-pixel grid — the same construction
 * as the unit and building sprites, so the legend reads as part of the game
 * rather than as a web page pasted over it.
 */
const ART: Readonly<Record<string, Draw>> = {
  rose: (g) => {
    g.rect(14, 16, 4, 14).fill({ color: 0x2f6b32 });
    g.rect(8, 22, 6, 3).fill({ color: 0x3d8a40 });
    g.rect(18, 19, 6, 3).fill({ color: 0x3d8a40 });
    g.rect(10, 4, 12, 12).fill({ color: 0xc8323c });
    g.rect(12, 6, 8, 8).fill({ color: 0xe04a54 });
    g.rect(14, 8, 4, 4).fill({ color: 0x8d1f27 });
  },
  doughnut: (g) => {
    g.rect(6, 8, 20, 16).fill({ color: 0xc98a4b });
    g.rect(8, 6, 16, 4).fill({ color: 0xe8a765 });
    g.rect(8, 10, 16, 6).fill({ color: 0xf2b6d0 });
    g.rect(12, 12, 8, 8).fill({ color: 0x2a1d16 });
    g.rect(10, 11, 3, 2).fill({ color: 0x6ad0e0 });
    g.rect(19, 14, 3, 2).fill({ color: 0xf5e05a });
  },
  gg: (g) => {
    g.rect(4, 8, 24, 16).fill({ color: 0x243244 });
    g.rect(6, 10, 20, 12).fill({ color: 0x3f6ea8 });
    g.rect(9, 13, 4, 6).fill({ color: 0xe8c46a });
    g.rect(9, 13, 2, 2).fill({ color: 0xf6e2a8 });
    g.rect(17, 13, 4, 6).fill({ color: 0xe8c46a });
    g.rect(17, 13, 2, 2).fill({ color: 0xf6e2a8 });
  },
  gamepad: (g) => {
    g.rect(4, 12, 24, 12).fill({ color: 0x4a5666 });
    g.rect(6, 10, 20, 4).fill({ color: 0x5f6d80 });
    g.rect(8, 16, 3, 3).fill({ color: 0x1a2129 });
    g.rect(11, 13, 3, 3).fill({ color: 0x1a2129 });
    g.rect(11, 19, 3, 3).fill({ color: 0x1a2129 });
    g.rect(19, 15, 4, 4).fill({ color: 0xc8323c });
    g.rect(23, 19, 4, 4).fill({ color: 0x7fb4e8 });
  },
  rocket: (g) => {
    g.rect(13, 2, 6, 18).fill({ color: 0xd8dee6 });
    g.rect(15, 4, 2, 14).fill({ color: 0xf4f7fa });
    g.rect(14, 0, 4, 4).fill({ color: 0xc8323c });
    g.rect(9, 14, 4, 8).fill({ color: 0xa8462f });
    g.rect(19, 14, 4, 8).fill({ color: 0xa8462f });
    g.rect(13, 20, 6, 5).fill({ color: 0xe8875f });
    g.rect(14, 25, 4, 5).fill({ color: 0xe8c46a });
  },
  galaxy: (g) => {
    g.rect(2, 14, 28, 4).fill({ color: 0x5b3f8f });
    g.rect(6, 10, 20, 12).fill({ color: 0x7a56b8 });
    g.rect(10, 8, 12, 16).fill({ color: 0x9b7ad6 });
    g.rect(13, 12, 6, 8).fill({ color: 0xf2e6c8 });
    g.rect(4, 4, 2, 2).fill({ color: 0xf6e2a8 });
    g.rect(26, 7, 2, 2).fill({ color: 0xf6e2a8 });
    g.rect(22, 26, 2, 2).fill({ color: 0xf6e2a8 });
  },
};

/** Anything without art of its own gets a plain coin. */
const FALLBACK: Draw = (g) => {
  g.rect(6, 6, 20, 20).fill({ color: 0xc9a227 });
  g.rect(9, 9, 14, 14).fill({ color: 0xe8c46a });
  g.rect(13, 12, 6, 8).fill({ color: 0x8a6f1a });
};

/** A key that survives punctuation and case: "GG" and "gg" are one gift. */
function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Load the icon for a gift.
 *
 * Official art in `public/gifts/` wins; otherwise the drawn version is rasterised
 * once and cached. Falling back rather than failing matters — TikTok adds gifts
 * constantly, and a missing icon must never be a missing legend entry.
 */
export async function giftIcon(name: string, renderer: Renderer): Promise<Texture> {
  const key = slug(name);
  const cached = CACHE.get(key);
  if (cached) return cached;

  try {
    const supplied = await Assets.load<Texture>(`/gifts/${key}.png`);
    if (supplied) {
      CACHE.set(key, supplied);
      return supplied;
    }
  } catch {
    // No file for this gift; draw it instead.
  }

  const graphics = new Graphics();
  (ART[key] ?? FALLBACK)(graphics);
  const texture = renderer.generateTexture({
    target: graphics,
    // The icons are pixel art on a 32-pixel grid; anything else smears them.
    resolution: 1,
  });
  graphics.destroy();
  CACHE.set(key, texture);
  return texture;
}

const CACHE = new Map<string, Texture>();
