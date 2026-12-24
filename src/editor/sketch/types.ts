// Sketch mode: tool names, session state and hit types.
import { ConType, SkCon, Sketch, type SketchPickedPoint } from '../../sketch/model';
import { Mat, Obj, Pt, type SubPath } from '../../model';
import { type SketchArcMode } from '../../sketch/arcTangent';
import { type SketchCircleMode } from '../../sketch/circleModes';
import { type SketchConstrMode } from '../../sketch/constrLines';
import { type SketchCorner } from '../../sketch/corner';
import { type SketchDiagnostic } from '../../sketch/diagnostics';
import { type SketchDrawLine } from '../../sketch/sidepanel';
import { type SketchPolygonMode } from '../../sketch/polygon';
import { type SketchRectMode } from '../../sketch/rectModes';
import { type SketchSegment } from '../../sketch/polyline';
import { type SketchSlotMode } from '../../sketch/slotModes';
import { type SketchSplit } from '../../sketch/split';
import { type SketchTrim } from '../../sketch/trim';
import { SolveResult } from '../../sketch/solver';
import { type TrimSpan } from '../../sketch/trimSpans';
import { planSplitInset } from '../../sketch/splitInset';
import { type PatternDraft } from './patternDraft';

export type SkTool = 'select' | 'line' | 'constr' | 'polyline' | 'rect' | 'centerRect' | 'roundRect' | 'circle' | 'ellipse' | 'arc' | 'point' | 'slot' | 'polygon' | 'circleOffset' | 'dim' | 'trim' | 'extend' | 'split' | 'chamfer' | 'fillet' | 'rotate' | 'mirror';
export const isSketchTransform = (tool?: SkTool): tool is 'rotate' | 'mirror' => tool === 'rotate' || tool === 'mirror';
export const isSketchShapePlacement = (tool?: SkTool): tool is 'slot' | 'polygon' | 'roundRect' | 'rotate' | 'mirror' => tool === 'slot' || tool === 'polygon' || tool === 'roundRect' || isSketchTransform(tool);

export const isSketchCircleTool = (tool?: SkTool): tool is 'circleOffset' => tool === 'circleOffset';

export function isSketchLineEdit(tool?: SkTool): tool is 'trim' | 'extend' | 'split' | 'chamfer' | 'fillet' {
  return tool === 'trim' || tool === 'extend' || tool === 'split' || tool === 'chamfer' || tool === 'fillet';
}
export type SketchLinePlan = SketchTrim | TrimSpan | SketchSplit | SketchCorner;
export type SketchRelationAction = ConType | 'collinear' | 'joinEnds';

/** Was unter dem Mauszeiger liegt: Punkt, Element oder Bemaßung/Beziehung (Symbol) */
export type SkHit = { kind: 'pt' | 'ent' | 'con'; id: number } | null;

export interface SketchSession {
  obj: Obj;
  /** Welt-Matrix des Objekts (Skizze → Welt) */
  m: Mat;
  sk: Sketch;
  /** zuletzt geschriebener Stand (erkennt Undo/Redo von außen) */
  json: string;
  /** Stand beim Öffnen (Abbrechen) */
  orig: string;
  tool: SkTool;
  sel: Set<number>;
  hover: SkHit;
  /** Konstruktions-Modus: neu gezeichnete Elemente erhalten aux (G schaltet um, Auswahl-Toggle bleibt) */
  drawAux: boolean;
  /** Zeichenmodus für neue Linien: Mittellinie/Unendlich (nur Linienwerkzeug; Konstruktion läuft über drawAux) */
  drawLine: SketchDrawLine;
  /** Sichtbarkeitsschalter des Seitenmenüs: reine Anzeige, ändern nie Geometrie, Bestimmung oder Ausgabe.
   * Ausgeblendete Konstruktionsgeometrie ist auch nicht fangbar (kein Kanten-/Mittenfang, keine Auswahl). */
  showRelations: boolean;
  showDims: boolean;
  showPoints: boolean;
  showConstruction: boolean;
  /** Fangschalter der Skizze: false schaltet snapPt für die Platzierung aus (Session-Flag, Standard an) */
  sketchSnap: boolean;
  /** Solver-DOF beim Sitzungsbeginn: Basis des Bestimmungsbalkens (null = nie erfundene Prozente, Balken aus) */
  startDof: number | null;
  snapCycle?: { at: Pt; index: number };
  snapPointer?: Pt;
  linkedSnap?: boolean;
  boundCrossSnap?: boolean;
  mirrorLineMode?: boolean;
  /** Muster-Entwurf (Phase 2): Fenster-Entwurf — Klicks routen hierher, Commit erst bei OK/Übernehmen. */
  patternDraft?: PatternDraft | null;
  /** Abstands-Ziehen (Phase 3): Pfeil-Richtung, Zeiger und wiederherzustellender Text (nur Entwurf, kein Commit). */
  patternDrag?: { dir: 0 | 1; pointerId: number; restore: string } | null;
  /** Schließer des Muster-Fensters (DOM, gesetzt von sketchPanel). */
  patternClose?: (() => void) | null;
  /** Punkte der Linie/Form im Entstehen (ids) bzw. Klickpunkte */
  draft: SketchPickedPoint[];
  draftIds: (number | null)[];
  polyline?: { start: SketchPickedPoint; startId: number | null; segments: SketchSegment[]; through?: SketchPickedPoint; throughId?: number | null };
  polylineArc?: boolean;
  polylinePointer?: number;
  polygonSides?: number;
  polygonMode?: SketchPolygonMode;
  /** Kreismodus des Kreiswerkzeugs (Werkzeug-Button, Default Mitte+Rand wie bisher) */
  circleMode?: SketchCircleMode;
  /** Rechteckmodus des Rechteckwerkzeugs (Werkzeug-Button, Default 2 Ecken wie bisher) */
  rectMode?: SketchRectMode;
  /** Langlochmodus des Langlochwerkzeugs (Werkzeug-Button, Default Mitte-zu-Mitte wie bisher) */
  slotMode?: SketchSlotMode;
  /** Konstruktionslinienmodus des Konstruktionslinien-Werkzeugs (Werkzeug-Button, Default frei) */
  constrMode?: SketchConstrMode;
  /** gesammelte Referenzen der Konstruktionslinien-Modi (flüchtig, keine Geometrie) */
  constrRefs?: number[];
  /** Cursor-Ablage des Referenzklicks (Seite für Tangenten/Halbierende, flüchtig) */
  constrCursor?: Pt;
  /** Bogenmodus des Bogenwerkzeugs (Werkzeug-Button, Default Mitte-Anfang-Ende wie bisher) */
  arcMode?: SketchArcMode;
  /** Referenz-Element des Tangentenbogens (flüchtig, keine Geometrie) */
  arcRef?: number;
  /** Gegenrichtung des Tangentenbogens (U-Taste, flüchtig) */
  arcFlip?: boolean;
  /** gesammelte Tangentenziele des Kreismodus (flüchtig, keine Geometrie) */
  circleRefs?: number[];
  splitInsetPending?: NonNullable<ReturnType<typeof planSplitInset>>;
  translationPreview?: { subs: SubPath[]; delta: Pt };
  centerRectPress?: { id: number; x: number; y: number; newCenter: boolean };
  trimPreview?: SketchLinePlan;
  trimPointer?: number;
  trimPressed?: SketchLinePlan;
  trimPending?: boolean;
  polylineKeys?: Pt;
  frame?: { from: Pt; to: Pt; additive: boolean; pointerId?: number };
  frameKeys?: Pt;
  /** gewählte Elemente des Bemaßungs-Werkzeugs */
  dimPick: SkHit[];
  valueEdit?: { controller: AbortController; draft?: SkCon };
  dimPress?: { pointerId: number; hit: SkHit };
  /** Durchmesser/Radius-Umschaltung der ausstehenden runden Wahl (Taste U oder Zweitklick) */
  dimRoundFlip?: boolean;
  relationPick?: { type: SketchRelationAction; previous: Set<number> };
  status: SolveResult | null;
  rejectedDiagnostics?: SketchDiagnostic[];
  drag: { pt: number; moved: boolean } | { con: number; start: Pt; at: Pt } | null;
  /** Lage der Symbol- und Bemaßungsbeschriftungen auf dem Bildschirm (für Treffertest) */
  labels: { id: number; x: number; y: number; w: number; h: number }[];
  /** Ansicht der Skizzen-Hilfslinien (flüchtig, wird nicht gespeichert) */
  guideHidden?: boolean;
  guideLocked?: boolean;
}
