/**
 * A no-op stand-in for pixi.js, so the simulation can run without a GPU or DOM.
 *
 * The sim layer touches PixiJS only to park sprites in a scene graph — nothing
 * in `World`, the entities or the AI ever reads a pixel back. That makes the
 * rendering side replaceable with objects that record the same calls and do
 * nothing, which is what lets a match run in Node at a few thousand ticks a
 * second instead of in a browser tab at wall-clock speed.
 *
 * Every class here implements only the surface the game actually calls. If a
 * new call site appears, this stub will throw rather than silently mislead —
 * a missing method is a real signal that the sim reached into the renderer.
 */

class Point {
  constructor(x = 0, y = 0) { this.x = x; this.y = y; }
  set(x = 0, y = x) { this.x = x; this.y = y; return this; }
  copyFrom(p) { this.x = p.x; this.y = p.y; return this; }
}

export class Container {
  constructor(options = {}) {
    this.children = [];
    this.parent = null;
    this.visible = options.visible ?? true;
    this.alpha = 1;
    this.rotation = 0;
    this.zIndex = 0;
    this.sortableChildren = false;
    this.eventMode = 'auto';
    this.label = options.label ?? '';
    this.position = new Point();
    this.scale = new Point(1, 1);
    this.pivot = new Point();
    this.anchor = new Point();
    this.tint = 0xffffff;
    this.filters = null;
    this.mask = null;
    this.cullable = false;
  }

  get x() { return this.position.x; }
  set x(v) { this.position.x = v; }
  get y() { return this.position.y; }
  set y(v) { this.position.y = v; }

  addChild(...kids) {
    for (const kid of kids) { kid.parent = this; this.children.push(kid); }
    return kids[0];
  }

  addChildAt(kid, index) {
    kid.parent = this;
    this.children.splice(index, 0, kid);
    return kid;
  }

  removeChild(...kids) {
    for (const kid of kids) {
      const at = this.children.indexOf(kid);
      if (at >= 0) { this.children.splice(at, 1); kid.parent = null; }
    }
    return kids[0];
  }

  removeChildren() { const old = this.children; this.children = []; return old; }
  removeFromParent() { this.parent?.removeChild(this); }
  getChildIndex(kid) { return this.children.indexOf(kid); }
  sortChildren() { this.children.sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0)); }
  setChildIndex(kid, index) {
    const at = this.children.indexOf(kid);
    if (at >= 0) { this.children.splice(at, 1); this.children.splice(index, 0, kid); }
  }
  destroy() { this.children = []; this.parent = null; }
  on() { return this; }
  off() { return this; }
  once() { return this; }
  emit() { return this; }
  getBounds() { return { x: 0, y: 0, width: 0, height: 0 }; }
  toGlobal(p) { return p; }
  toLocal(p) { return p; }
}

/** Every drawing verb returns `this`, matching Pixi v8's chaining API. */
export class Graphics extends Container {
  clear() { return this; }
  circle() { return this; }
  ellipse() { return this; }
  rect() { return this; }
  roundRect() { return this; }
  poly() { return this; }
  moveTo() { return this; }
  lineTo() { return this; }
  bezierCurveTo() { return this; }
  arc() { return this; }
  stroke() { return this; }
  fill() { return this; }
  beginPath() { return this; }
  closePath() { return this; }
  setStrokeStyle() { return this; }
  setFillStyle() { return this; }
}

export class Texture {
  constructor(options = {}) {
    this.width = options.width ?? 32;
    this.height = options.height ?? 32;
    this.source = options.source ?? { width: this.width, height: this.height };
    this.label = options.label ?? 'stub';
  }
  static from() { return new Texture(); }
  static get EMPTY() { return new Texture(); }
  destroy() {}
}

export class Sprite extends Container {
  constructor(options = {}) {
    super();
    this.texture = options instanceof Texture ? options : (options.texture ?? new Texture());
    this.width = this.texture.width;
    this.height = this.texture.height;
  }
  static from() { return new Sprite(); }
}

/** Screen-space repeating textures used by fallout/atmosphere overlays. */
export class TilingSprite extends Sprite {
  constructor(options = {}) {
    super(options);
    this.tilePosition = new Point();
    this.tileScale = new Point(1, 1);
  }
}

export class TextStyle {
  constructor(options = {}) { Object.assign(this, options); }
}

export class Text extends Container {
  constructor(options = {}) {
    super();
    this.text = options.text ?? '';
    this.style = options.style ?? new TextStyle();
    this.width = 0;
    this.height = 0;
  }
}

export class RenderTexture extends Texture {
  static create(options = {}) { return new RenderTexture(options); }
}

/** Never constructed by the sim — present so imports resolve. */
export class Renderer {
  render() {}
  destroy() {}
}
export class Application {
  async init() {}
  destroy() {}
}
export class CanvasSource {}
export class TextureStyle {}
export class FederatedPointerEvent {}
export class Rectangle {
  constructor(x = 0, y = 0, width = 0, height = 0) {
    Object.assign(this, { x, y, width, height });
  }
}
export { Point };
export const Assets = { load: async () => ({}), add: () => {} };
