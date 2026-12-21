// Fill pattern "Space-filling curve" (#639): a Hilbert or Peano curve with cells of the interval over the bounds of
// each island, split where it leaves the island. Even, technical, with many right angles.
import { defineFill, type FillPath, type Issue } from '../../sdk/ts/index';
import { insideTest, island, MAX_POINTS, roughClip } from './area';

type P = { curve: 'hilbert' | 'peano' };

/** Hilbert curve of side n (a power of 2): cell of index d */
function hilbertXY(n: number, d: number): [number, number] {
  let x = 0, y = 0, t = d;
  for (let s = 1; s < n; s *= 2) {
    const rx = 1 & (t >> 1), ry = 1 & (t ^ rx);
    if (ry === 0) {
      if (rx === 1) [x, y] = [s - 1 - x, s - 1 - y];
      [x, y] = [y, x];
    }
    x += s * rx;
    y += s * ry;
    t >>= 2;
  }
  return [x, y];
}

/** Peano curve of side 3^k: the cells in curve order (serpentine at every level) */
function peanoCells(k: number): number[] {
  // Digits of the index in base 3, two per level (x digit, y digit), Peano's reflections
  const n = 3 ** k, out: number[] = [];
  for (let d = 0; d < n * n; d++) {
    const digits: number[] = [];
    let t = d;
    for (let i = 0; i < 2 * k; i++) {
      digits.unshift(t % 3);
      t = Math.floor(t / 3);
    }
    let x = 0, y = 0;
    for (let i = 0; i < k; i++) {
      // Reflect a digit when the sum of the other axis' higher digits is odd
      let sy = 0, sx = 0;
      for (let j = 0; j < i; j++) {
        sx += digits[2 * j];
        sy += digits[2 * j + 1];
      }
      let dx = digits[2 * i], dy = digits[2 * i + 1];
      if ((sy + 0) % 2) dx = 2 - dx;
      if ((sx + digits[2 * i]) % 2) dy = 2 - dy;
      x = x * 3 + dx;
      y = y * 3 + dy;
    }
    out.push(x, y);
  }
  return out;
}

defineFill<P>({
  apply({ params, areas, interval: S, seed: _seed }) {
    const paths: FillPath[] = [];
    const issues: Issue[] = [];
    let points = 0;
    for (const rings of areas) {
      const isl = island(rings);
      const side = Math.max(isl.x1 - isl.x0, isl.y1 - isl.y0);
      const peano = params.curve === 'peano';
      const base = peano ? 3 : 2;
      const k = Math.max(1, Math.ceil(Math.log(side / S) / Math.log(base) - 1e-9));
      const n = base ** k;
      if (n * n > MAX_POINTS - points) {
        issues.push({ level: 'error', code: 'too-fine', values: { mm: Math.ceil((side / Math.sqrt(MAX_POINTS)) * 10) / 10 } });
        return { issues };
      }
      // Centre the curve on the island
      const ox = (isl.x0 + isl.x1) / 2 - (n * S) / 2, oy = (isl.y0 + isl.y1) / 2 - (n * S) / 2;
      const pts: number[] = [];
      if (peano) {
        const c = peanoCells(k);
        for (let i = 0; i < c.length; i += 2) pts.push(ox + (c[i] + 0.5) * S, oy + (c[i + 1] + 0.5) * S);
      } else
        for (let d = 0; d < n * n; d++) {
          const [x, y] = hilbertXY(n, d);
          pts.push(ox + (x + 0.5) * S, oy + (y + 0.5) * S);
        }
      for (const p of roughClip(pts, insideTest(isl), S / 2)) {
        points += p.length / 2;
        paths.push({ pts: p });
      }
    }
    return { paths, issues };
  },
});
