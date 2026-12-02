/**
 * Generation-only high-cost A*.
 *
 * Runtime units must never use this search: its purpose is to find the least
 * destructive route through an invalid generated board so the generator can
 * turn only the necessary walls into gates or ramps.
 */

const CARDINALS: readonly (readonly [number, number])[] = [
  [1, 0], [0, 1], [-1, 0], [0, -1],
];

interface HeapEntry {
  readonly index: number;
  readonly score: number;
  readonly serial: number;
}

class GenerationHeap {
  private readonly entries: HeapEntry[] = [];
  private serial = 0;

  get length(): number { return this.entries.length; }

  push(index: number, score: number): void {
    const entry = { index, score, serial: this.serial++ };
    let at = this.entries.length;
    this.entries.push(entry);
    while (at > 0) {
      const parent = (at - 1) >> 1;
      if (!before(entry, this.entries[parent])) break;
      this.entries[at] = this.entries[parent];
      at = parent;
    }
    this.entries[at] = entry;
  }

  pop(): HeapEntry {
    const first = this.entries[0];
    const tail = this.entries.pop();
    if (this.entries.length === 0 || !tail) return first;

    let at = 0;
    while (true) {
      const left = at * 2 + 1;
      const right = left + 1;
      if (left >= this.entries.length) break;
      let child = left;
      if (right < this.entries.length
        && before(this.entries[right], this.entries[left])) child = right;
      if (!before(this.entries[child], tail)) break;
      this.entries[at] = this.entries[child];
      at = child;
    }
    this.entries[at] = tail;
    return first;
  }
}

function before(a: HeapEntry, b: HeapEntry): boolean {
  return a.score < b.score || (a.score === b.score && a.serial < b.serial);
}

export interface GenerationPathResult {
  /** Full tile chain, including start and goal. */
  readonly path: Int32Array;
  readonly found: boolean;
  readonly totalCost: number;
  readonly expanded: number;
}

/**
 * @param edgeCost A finite, non-negative generation cost for `from -> to`.
 */
export function findGenerationPath(
  size: number,
  start: number,
  goal: number,
  edgeCost: (from: number, to: number) => number,
): GenerationPathResult {
  const tileCount = size * size;
  if (size <= 0 || start < 0 || goal < 0 || start >= tileCount || goal >= tileCount) {
    return { path: new Int32Array(0), found: false, totalCost: Infinity, expanded: 0 };
  }

  const scores = new Float64Array(tileCount);
  scores.fill(Infinity);
  const parents = new Int32Array(tileCount);
  parents.fill(-1);
  const closed = new Uint8Array(tileCount);
  const open = new GenerationHeap();

  scores[start] = 0;
  open.push(start, manhattan(start, goal, size));
  let expanded = 0;

  while (open.length > 0) {
    const current = open.pop().index;
    if (closed[current]) continue;
    closed[current] = 1;
    if (current === goal) {
      return {
        path: reconstruct(parents, goal),
        found: true,
        totalCost: scores[goal],
        expanded,
      };
    }
    expanded++;

    const x = current % size;
    const y = (current / size) | 0;
    for (const [dx, dy] of CARDINALS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const next = ny * size + nx;
      if (closed[next]) continue;
      const cost = edgeCost(current, next);
      if (!Number.isFinite(cost) || cost < 0) continue;
      const candidate = scores[current] + cost;
      if (candidate >= scores[next]) continue;
      scores[next] = candidate;
      parents[next] = current;
      open.push(next, candidate + manhattan(next, goal, size));
    }
  }

  return { path: new Int32Array(0), found: false, totalCost: Infinity, expanded };
}

function reconstruct(parents: Int32Array, goal: number): Int32Array {
  const reversed: number[] = [];
  let at = goal;
  let guard = parents.length + 1;
  while (at >= 0 && guard-- > 0) {
    reversed.push(at);
    at = parents[at];
  }
  reversed.reverse();
  return Int32Array.from(reversed);
}

function manhattan(a: number, b: number, size: number): number {
  const ax = a % size;
  const ay = (a / size) | 0;
  const bx = b % size;
  const by = (b / size) | 0;
  return Math.abs(ax - bx) + Math.abs(ay - by);
}
