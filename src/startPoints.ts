import type { Editor } from './editor';
import { makeJob } from './laser';
import { moveStartPoint } from './gcode';

/** Debounce bündelt schnelle Eingabeserien (Ziehen, Tippen) zu einem Planungslauf. */
const DEBOUNCE_MS = 150;

/**
 * Plant den Overlayjob (Vorschaujob ohne Rasterpixel: Marker schließen Raster aus, daher kein
 * UI-thread-blockierender Pixel-/Scanzeilenlauf) neu und cachet die Punkte in
 * Editor-Weltkoordinaten (Bett-/Maschinenkoordinaten sind y-up, Editor-Welt y-runter:
 * y = bed.h - y). Alte Punkte bleiben bis zum frischen Ergebnis verborgen; die
 * Generation stellt sicher, dass Ergebnisse überholter oder fehlgeschlagener Läufe
 * niemals wieder eingeblendet werden.
 */
export function scheduleStartPoints(ed: Editor): void {
  if (!ed.showStartPoints) {
    cancelStartPoints(ed);
    return;
  }
  if (ed.startPointsTimer) clearTimeout(ed.startPointsTimer);
  // Lauf sofort markieren: schon beim Scheduling eintreffende Ergebnisse älterer Läufe sind überholt
  // und dürfen nicht mehr eingeblendet werden (Gen wird erst hier und in cancelStartPoints erhöht).
  ed.startPointsGen++;
  ed.startPointsCache = null;
  ed.redraw();
  ed.startPointsTimer = setTimeout(() => {
    ed.startPointsTimer = null;
    const gen = ed.startPointsGen;
    makeJob(ed, true, undefined, true)
      .then((job) => {
        if (gen !== ed.startPointsGen || !ed.showStartPoints) return;
        const bedH = ed.doc.bed.h;
        const pts: Array<{ x: number; y: number }> = [];
        for (const i of job.moves.starts) {
          const p = moveStartPoint(job.moves, i);
          pts.push({ x: p.x, y: bedH - p.y });
        }
        ed.startPointsCache = pts;
        ed.redraw();
      })
      .catch(() => {
        // Bei Planungsfehler bleiben die Punkte verborgen (keine alten Punkte einblenden).
      });
  }, DEBOUNCE_MS);
}

/** Ausstehende Planung abbrechen und Punkte verbergen (z. B. Einstellung aus oder Dokumentwechsel). */
export function cancelStartPoints(ed: Editor): void {
  if (ed.startPointsTimer) {
    clearTimeout(ed.startPointsTimer);
    ed.startPointsTimer = null;
  }
  ed.startPointsGen++;
  ed.startPointsCache = null;
}