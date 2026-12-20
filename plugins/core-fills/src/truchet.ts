// Fill pattern "Truchet arcs" (#639): square tiles, each turned at random, carry quarter circles around two opposite
// corners. The arcs of neighbouring tiles meet and form long winding lines and closed loops; with several strands
// per tile the lines run side by side at the interval.
import { defineFill, type FillPath, type Issue } from '../../sdk/ts/index';
import { boundsOf, island, MAX_POINTS, random } from './area';

type P = { strands: number };

defineFill<P>({
  apply({ params, areas, interval: S, seed }) {
    const issues: Issue[] = [];
    if (!areas.length) return { paths: [] };
    const k = Math.max(1, Math.min(8, Math.round(params.strands)));
    // Strands at the interval around the middle of the edges (radius T/2 ± …); the tile is just large enough that
    // the bands around two opposite corners keep half an interval apart on the diagonal
    const T = ((k + 0.5) * S) / (Math.SQRT2 - 1);
    const rad = (t: number) => T / 2 + (t - (k - 1) / 2) * S;
    const b = boundsOf(areas.map(island));
    const nx = Math.ceil((b.x1 - b.x0) / T), ny = Math.ceil((b.y1 - b.y0) / T);
    const ox = (b.x0 + b.x1) / 2 - (nx * T) / 2, oy = (b.y0 + b.y1) / 2 - (ny * T) / 2;
    const perArc = (r: number) => Math.max(3, Math.ceil(((Math.PI / 2) * r) / 0.3));
    let est = 0;
    for (let t = 0; t < k; t++) est += 2 * perArc(rad(t));
    if (nx * ny * est > MAX_POINTS) {
      issues.push({ level: 'error', code: 'too-fine', values: { mm: Math.ceil(S * Math.sqrt((nx * ny * est) / MAX_POINTS) * 10) / 10 } });
      return { issues };
    }
    const n = k;
    // Points on tile edges, at the radii from the edge's start: horizontal edges (nx × (ny + 1)) then vertical
    // ((nx + 1) × ny), n points each; the radii lie symmetric about the middle, so both corners use the same points
    const H = (i: number, j: number, t: number) => (j * nx + i) * n + t;
    const V0 = nx * (ny + 1) * n;
    const V = (i: number, j: number, t: number) => V0 + (j * (nx + 1) + i) * n + t;
    const count = V0 + (nx + 1) * ny * n;
    const pos = (id: number): [number, number] => {
      if (id < V0) {
        const t = id % n, e = Math.floor(id / n), i = e % nx, j = Math.floor(e / nx);
        return [ox + i * T + rad(t), oy + j * T];
      }
      const q = id - V0, t = q % n, e = Math.floor(q / n), i = e % (nx + 1), j = Math.floor(e / (nx + 1));
      return [ox + i * T, oy + j * T + rad(t)];
    };
    // Two arcs at most per point (one in each tile beside it): partner point and arc centre
    const link = new Int32Array(count * 2).fill(-1);
    const centre = new Float64Array(count * 4);
    const join = (a: number, c: number, cx: number, cy: number) => {
      for (const [p, q] of [[a, c], [c, a]]) {
        const s = link[2 * p] < 0 ? 0 : 1;
        link[2 * p + s] = q;
        centre[4 * p + 2 * s] = cx;
        centre[4 * p + 2 * s + 1] = cy;
      }
    };
    const rnd = random(seed);
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const x0 = ox + i * T, y0 = oy + j * T;
        const flip = rnd() < 0.5;
        for (let t = 0; t < k; t++) {
          const u = n - 1 - t;
          if (!flip) {
            join(H(i, j, t), V(i, j, t), x0, y0); // around the corner at (x0, y0)
            join(H(i, j + 1, u), V(i + 1, j, u), x0 + T, y0 + T);
          } else {
            join(H(i, j, u), V(i + 1, j, t), x0 + T, y0);
            join(V(i, j, u), H(i, j + 1, t), x0, y0 + T);
          }
        }
      }
    // Walk the lines: open chains from their ends first, then the closed loops
    const used = new Uint8Array(count);
    const paths: FillPath[] = [];
    const walk = (start: number) => {
      const pts: number[] = [...pos(start)];
      used[start] = 1;
      let prev = -1, cur = start;
      for (;;) {
        const s = link[2 * cur] >= 0 && link[2 * cur] !== prev ? 0 : link[2 * cur + 1] >= 0 && link[2 * cur + 1] !== prev ? 1 : -1;
        // A loop of one arc pair cannot happen (two arcs never join the same two points), so a seen partner ends it
        if (s < 0) break;
        const nxt = link[2 * cur + s];
        const cx = centre[4 * cur + 2 * s], cy = centre[4 * cur + 2 * s + 1];
        const [ax, ay] = pos(cur), [bx, by] = pos(nxt);
        const r = Math.hypot(ax - cx, ay - cy);
        const a0 = Math.atan2(ay - cy, ax - cx);
        let da = Math.atan2(by - cy, bx - cx) - a0;
        while (da > Math.PI) da -= 2 * Math.PI;
        while (da < -Math.PI) da += 2 * Math.PI;
        const m = perArc(r);
        for (let q = 1; q <= m; q++) pts.push(cx + r * Math.cos(a0 + (da * q) / m), cy + r * Math.sin(a0 + (da * q) / m));
        prev = cur;
        cur = nxt;
        if (used[cur]) break;
        used[cur] = 1;
      }
      if (pts.length >= 4) paths.push({ pts });
    };
    for (let p = 0; p < count; p++) if (!used[p] && link[2 * p] >= 0 && link[2 * p + 1] < 0) walk(p);
    for (let p = 0; p < count; p++) if (!used[p] && link[2 * p] >= 0) walk(p);
    return { paths, issues };
  },
});
