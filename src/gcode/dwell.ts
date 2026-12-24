// Dwell time of one move. Kept apart from gcode.ts so light modules (energy estimate) can use it
// without pulling in the whole job builder (fonts, Clipper, images).
import type { Estimate, Moves } from '../gcode';

/** Ausgeführte Pause vor Bewegung i; i === n bezeichnet die Endpause. */
export function dwellSeconds(mv: Moves, i: number, timing?: Pick<Estimate, 'dwellIncluded'>): number {
  if (timing?.dwellIncluded === false) return 0;
  const sec = (i === mv.n ? mv.dwellTrailing?.sec : mv.dwell[i]) ?? 0;
  return Number.isFinite(sec) && sec > 0 ? sec : 0;
}
