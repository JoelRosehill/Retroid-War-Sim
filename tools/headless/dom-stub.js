/**
 * Just enough DOM for code that rasterises a `PixelCanvas`.
 *
 * Most sprite work is skipped headlessly by stubbing `SpriteLibrary` outright,
 * but a few things rasterise on demand outside it — `StencilCache` bakes a
 * nameplate the first time a machine wears one, and a monument's plate does the
 * same when it is set. Those run inside the simulation rather than inside the
 * bake, so a probe reaches them and falls over on `document`.
 *
 * This provides a canvas that accepts pixels and remembers nothing. Under the
 * pixi stub the resulting texture is never sampled, so the shape has to be
 * right and the pixels do not — the same bargain `sprites-stub.js` makes.
 */
export function installDomStub() {
  if (typeof globalThis.document !== 'undefined') return;

  const makeContext = (width, height) => ({
    canvas: null,
    createImageData: (w, h) => ({
      width: w, height: h, data: new Uint8ClampedArray(w * h * 4),
    }),
    putImageData: () => {},
    getImageData: (x, y, w, h) => ({
      width: w, height: h, data: new Uint8ClampedArray(w * h * 4),
    }),
    drawImage: () => {},
    clearRect: () => {},
    fillRect: () => {},
    width, height,
  });

  globalThis.document = {
    createElement(tag) {
      if (tag !== 'canvas') return { tagName: String(tag).toUpperCase() };
      const canvas = {
        width: 1,
        height: 1,
        tagName: 'CANVAS',
        getContext: () => makeContext(canvas.width, canvas.height),
      };
      return canvas;
    },
  };
}
