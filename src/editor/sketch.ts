// Editor: Skizzenmodus. Eine Skizze (Generator-Objekt gen 'sketch') wird mit Doppelklick geöffnet; Linien, Rechtecke,
// Kreise und Bögen zeichnen, Beziehungen und Bemaßungen setzen, Punkte ziehen. Der Löser (PlaneGCS) hält alle
// Beziehungen ein. Jede Änderung ist ein Undo-Schritt; der Umriss des Objekts wird sofort neu gebaut.
// The code lives in src/editor/sketch/: the sketch-mode methods are split into several classes (session, pick,
// patternTool, draw, pointer, dims, keys) that editor.ts composes into Editor like its other parts.
export { isSketchCircleTool, isSketchLineEdit, isSketchShapePlacement, isSketchTransform } from './sketch/types';
export type { SkHit, SkTool, SketchRelationAction, SketchSession } from './sketch/types';
export { PATTERN_PREVIEW_SUB_CAP, PATTERN_TITLES, cachedPatternPreviewGeom, clearPatternSingle, formatPatternSpacing, openPatternEdit, openPatternEditForSelection, patternBadgeAnchor, patternCount2Max, patternDraftSignature, patternHitOfSelection, patternOwnerOfId, patternParamResolver, patternPreviewGeom, patternSingleOf, patternSpacingArrows, planPatternParamRefresh, projectPatternSpacing, renameSketchParam, setPatternDialogRefresh, setPatternEditOpener, sketchUsesParam, validatePatternDraft } from './sketch/patternDraft';
export type { PatternDraft, PatternDraftSpot, PatternParamResolver, PatternParamUpdate, PatternSpacingArrow, PatternToolKind } from './sketch/patternDraft';
export { CON_BUTTONS, CON_GLYPHS, CON_LABELS, conFromSel, dimTitle, isSketchObj, sketchDimensionTitle, sketchOpenEnds } from './sketch/helpers';
export { EditorSketch } from './sketch/session';
export { EditorSketchPick } from './sketch/pick';
export { EditorSketchPatternTool } from './sketch/patternTool';
export { EditorSketchDraw } from './sketch/draw';
export { EditorSketchPointer } from './sketch/pointer';
export { EditorSketchDims } from './sketch/dims';
export { EditorSketchKeys } from './sketch/keys';
import { EditorSketch } from './sketch/session';
import { EditorSketchPick } from './sketch/pick';
import { EditorSketchPatternTool } from './sketch/patternTool';
import { EditorSketchDraw } from './sketch/draw';
import { EditorSketchPointer } from './sketch/pointer';
import { EditorSketchDims } from './sketch/dims';
import { EditorSketchKeys } from './sketch/keys';
/** All sketch-mode parts, in the order editor.ts composes them (tests build a sketch-only editor from them) */
export const SKETCH_PARTS = [EditorSketch, EditorSketchPick, EditorSketchPatternTool, EditorSketchDraw, EditorSketchPointer, EditorSketchDims, EditorSketchKeys];
