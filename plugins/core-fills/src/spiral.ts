// Fill pattern "Spiral" (#639): a round or square spiral with the interval between its turns, from the middle of
// each island or one for all islands. The double spiral runs in and out again on one line (Fermat spiral).
import { defineFill, type FillPath, type Issue } from '../../sdk/ts/index';
import { boundsOf, insideTest, island, MAX_POINTS, roughClip, type Island } from './area';

type P = { form: 'round' | 'square' | 'double'; center: 'each' | 'all' };

/** Round spiral (Archimedes) from (cx, cy) out to radius r, interval S between turns */
function round(cx: number, cy: number, r: number, S: number): number[] {
  const out: number[] = [];
  let th = 0;
  for (;;) {
    const rad = (S * th) / (2 * Math.PI);
    out.push(cx + rad * Math.cos(th), cy + rad * Math.sin(th));
    if (rad > r) break;
    // About 0.2 mm along the curve, finer near the centre
    th += Math.min(0.5, 0.2 / Math.max(rad, 0.2));
  }
  return out;
}

/** Fermat spiral: in on one arm, out on the other, the arms interleaved with the interval between them */
function double(cx: number, cy: number, r: number, S: number): number[] {
  const arm = round(0, 0, r, 2 * S);
  const out: number[] = [];
  // Inwards on the first arm, outwards on the arm turned by 180°
  for (let i = arm.length - 2; i >= 0; i -= 2) out.push(cx + arm[i], cy + arm[i + 1]);
  for (let i = 2; i < arm.length; i += 2) out.push(cx - arm[i], cy - arm[i + 1]);
  return out;
}

/** Square spiral: straight legs growing by the interval */
function square(cx: number, cy: number, r: number, S: number): number[] {
  const out = [cx, cy];
  let x = cx, y = cy, len = S, dir = 0;
  const dx = [1, 0, -1, 0], dy = [0, 1, 0, -1];
  while (len < 2 * r + 2 * S) {
    x += dx[dir] * len;
    y += dy[dir] * len;
    out.push(x, y);
    if (dir % 2 === 1) len += S;
    dir = (dir + 1) % 4;
  }
  return out;
}

defineFill<P>({
  apply({ params, areas, interval: S }) {
    const paths: FillPath[] = [];
    const issues: Issue[] = [];
    const list = areas.map(island);
    if (!list.length) return { paths };
    const groups: { centre: { x: number; y: number; r: number }; islands: Island[] }[] = [];
    const centreOf = (b: { x0: number; y0: number; x1: number; y1: number }) => {
      const x = (b.x0 + b.x1) / 2, y = (b.y0 + b.y1) / 2;
      return { x, y, r: Math.hypot(b.x1 - x, b.y1 - y) };
    };
    if (params.center === 'all') groups.push({ centre: centreOf(boundsOf(list)), islands: list });
    else for (const isl of list) groups.push({ centre: centreOf(isl), islands: [isl] });
    // Turns × points per turn, roughly: refuse before building millions of points
    const est = groups.reduce((s, g) => s + (Math.PI * g.centre.r * g.centre.r) / S / 0.2, 0);
    if (est > MAX_POINTS * 3) {
      issues.push({ level: 'error', code: 'too-fine', values: { mm: Math.ceil(S * (est / (MAX_POINTS * 3)) * 10) / 10 } });
      return { issues };
    }
    for (const g of groups) {
      const { x, y, r } = g.centre;
      const pts = params.form === 'square' ? square(x, y, r, S) : params.form === 'double' ? double(x, y, r, S) : round(x, y, r, S);
      // One spiral for several islands: split at every island it leaves
      const tests = g.islands.map(insideTest);
      const inside = (px: number, py: number) => tests.some((f) => f(px, py));
      for (const p of roughClip(pts, inside, S / 2)) paths.push({ pts: p });
    }
    return { paths, issues };
  },
});
