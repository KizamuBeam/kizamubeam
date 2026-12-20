// Fill pattern "Waves" (#639): lines at the interval, each one a sine, zigzag or square wave, at any angle. The
// lines run back and forth; the app clips them to the areas.
import { defineFill, type FillPath, type Issue } from '../../sdk/ts/index';
import { boundsOf, island, MAX_POINTS } from './area';

type P = { shape: 'sine' | 'zigzag' | 'square'; amplitude: number; wavelength: number; angle: number };

defineFill<P>({
  apply({ params, areas, interval: S }) {
    const issues: Issue[] = [];
    if (!areas.length) return { paths: [] };
    const b = boundsOf(areas.map(island));
    const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    const A = params.amplitude, L = Math.max(0.5, params.wavelength);
    // Lines in a turned frame (u along the line, v across), long enough to cover the bounds at any angle
    const R = Math.hypot(b.x1 - b.x0, b.y1 - b.y0) / 2 + A + S;
    const a = (params.angle * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
    const step = params.shape === 'sine' ? Math.min(0.5, L / 24) : L / 4;
    const perLine = Math.ceil((2 * R) / step) + 1;
    const lines = Math.ceil((2 * R) / S);
    if (perLine * lines > MAX_POINTS * 2) {
      issues.push({ level: 'error', code: 'too-fine', values: { mm: Math.ceil(S * ((perLine * lines) / (MAX_POINTS * 2)) * 10) / 10 } });
      return { issues };
    }
    const wave = (u: number): number => {
      const ph = (((u / L) % 1) + 1) % 1;
      if (params.shape === 'sine') return A * Math.sin(2 * Math.PI * ph);
      if (params.shape === 'zigzag') return A * (ph < 0.25 ? 4 * ph : ph < 0.75 ? 2 - 4 * ph : 4 * ph - 4);
      return ph < 0.5 ? A : -A;
    };
    const paths: FillPath[] = [];
    for (let k = 0; k <= lines; k++) {
      const v = -R + k * S;
      const pts: number[] = [];
      const push = (u: number, w: number) => pts.push(cx + u * ca - (v + w) * sa, cy + u * sa + (v + w) * ca);
      if (params.shape === 'square') {
        // Square wave: vertical steps at every half wavelength
        let u = -R - (((-R / L) % 1) + 1) % 1 * L;
        push(u, wave(u + 1e-6));
        while (u < R) {
          const w = wave(u + 1e-6);
          push(u + L / 2, w);
          push(u + L / 2, -w);
          u += L / 2;
        }
      } else for (let u = -R; u <= R + step / 2; u += step) push(u, wave(u));
      // Every second line backwards, so the laser goes back and forth
      if (k % 2) {
        const rev: number[] = [];
        for (let i = pts.length - 2; i >= 0; i -= 2) rev.push(pts[i], pts[i + 1]);
        paths.push({ pts: rev });
      } else paths.push({ pts });
    }
    return { paths, issues };
  },
});
