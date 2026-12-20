// Fill pattern "Maze" (#639): a random spanning tree on a grid of twice the interval, traced around. The trace is
// one closed line per connected part of an island that never crosses itself; neighbouring lines keep the interval.
import { defineFill, type FillPath, type Issue } from '../../sdk/ts/index';
import { dropCollinear, island, MAX_POINTS, random, smoothLoop, spanHolds, spans } from './area';

type P = { rounded: boolean };

defineFill<P>({
  apply({ params, areas, interval, seed }) {
    const S = interval;
    const rnd = random(seed);
    const paths: FillPath[] = [];
    const issues: Issue[] = [];
    let points = 0;
    for (const rings of areas) {
      const isl = island(rings);
      // Fine pixels of size S from half an interval inside the bounds; tree nodes on even pixels
      const ox = isl.x0 + S / 2, oy = isl.y0 + S / 2;
      const nx = Math.floor((isl.x1 - ox) / S), ny = Math.floor((isl.y1 - oy) / S);
      if (nx < 1 || ny < 1) continue;
      if (nx * ny > 4 * MAX_POINTS) {
        issues.push({ level: 'error', code: 'too-fine', values: { mm: Math.ceil(Math.sqrt(((isl.x1 - isl.x0) * (isl.y1 - isl.y0)) / (4 * MAX_POINTS)) * 10) / 10 } });
        return { issues };
      }
      // A pixel is usable when it lies inside: tested on two lines just inside its top and bottom edge
      const m = 0.02 * S;
      const rowOk: Uint8Array[] = [];
      for (let b = 0; b < ny; b++) {
        const lo = spans(isl, oy + b * S + m), hi = spans(isl, oy + (b + 1) * S - m);
        const row = new Uint8Array(nx);
        for (let a = 0; a < nx; a++) {
          const x0 = ox + a * S + m, x1 = ox + (a + 1) * S - m;
          row[a] = spanHolds(lo, x0, x1) && spanHolds(hi, x0, x1) ? 1 : 0;
        }
        rowOk.push(row);
      }
      const ok = (a: number, b: number) => a >= 0 && b >= 0 && a < nx && b < ny && rowOk[b][a] === 1;
      // Tree on the even pixels (nodes), joined through the odd pixel between two nodes
      const cw = Math.floor((nx + 1) / 2), chh = Math.floor((ny + 1) / 2);
      const seen = new Uint8Array(cw * chh);
      const filled = new Uint8Array(nx * ny);
      const stack: number[] = [];
      for (let start = 0; start < cw * chh; start++) {
        const si = start % cw, sj = Math.floor(start / cw);
        if (seen[start] || !ok(2 * si, 2 * sj)) continue;
        seen[start] = 1;
        filled[2 * sj * nx + 2 * si] = 1;
        stack.push(start);
        while (stack.length) {
          const c = stack[stack.length - 1];
          const i = c % cw, j = Math.floor(c / cw);
          const nb: number[] = [];
          for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const qi = i + di, qj = j + dj;
            if (qi < 0 || qj < 0 || qi >= cw || qj >= chh || seen[qj * cw + qi]) continue;
            if (ok(2 * qi, 2 * qj) && ok(2 * i + di, 2 * j + dj)) nb.push(qj * cw + qi);
          }
          if (!nb.length) {
            stack.pop();
            continue;
          }
          const q = nb[Math.floor(rnd() * nb.length)];
          const qi = q % cw, qj = Math.floor(q / cw);
          seen[q] = 1;
          filled[2 * qj * nx + 2 * qi] = 1;
          filled[(j + qj) * nx + (i + qi)] = 1;
          stack.push(q);
        }
      }
      // Outline of the filled pixels, pixel on the left of each edge; corners are vertex ids (nx + 1) × (ny + 1)
      const W = nx + 1;
      const next = new Int32Array(W * (ny + 1)).fill(-1);
      const f = (a: number, b: number) => a >= 0 && b >= 0 && a < nx && b < ny && filled[b * nx + a] === 1;
      for (let b = 0; b < ny; b++)
        for (let a = 0; a < nx; a++) {
          if (!f(a, b)) continue;
          if (!f(a, b - 1)) next[b * W + a] = b * W + a + 1;
          if (!f(a + 1, b)) next[b * W + a + 1] = (b + 1) * W + a + 1;
          if (!f(a, b + 1)) next[(b + 1) * W + a + 1] = (b + 1) * W + a;
          if (!f(a - 1, b)) next[(b + 1) * W + a] = b * W + a;
        }
      for (let v0 = 0; v0 < next.length; v0++) {
        if (next[v0] < 0) continue;
        const loop: number[] = [];
        let v = v0;
        while (next[v] >= 0) {
          loop.push(ox + (v % W) * S, oy + Math.floor(v / W) * S);
          const n = next[v];
          next[v] = -1;
          v = n;
        }
        loop.push(loop[0], loop[1]);
        let pts = dropCollinear(loop);
        if (params.rounded) pts = smoothLoop(pts);
        points += pts.length / 2;
        if (points > MAX_POINTS) {
          issues.push({ level: 'error', code: 'too-many' });
          return { issues };
        }
        paths.push({ pts });
      }
    }
    return { paths, issues };
  },
});
