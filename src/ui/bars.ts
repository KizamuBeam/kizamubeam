// Function bars (customizable, see toolbars/) and their actions.
import { Action, SEP, initToolbars, refreshBars } from '../toolbars';
import { EDIT_TITLE, cropDraftEnabled, runImageEdit } from '../imageCropUi';
import { Editor, Tool } from '../editor';
import { GENERATORS } from '../generators';
import { REL_HINTS, REL_LABELS, REL_MODES } from '../relations';
import { applyNewDocDefaults, device, frameJob, isPositionPick, openDeviceDialog, openDevicesDialog, openPreview, openRotaryDialog, saveGCode, startJob, toggleFrameRepeat, togglePositionPick } from '../laser';
import { cameraOverlaysVisible, toggleCameraOverlays } from '../cameraOverlayVisibility';
import { canEnterIsolation } from '../isolation';
import { commandFor, commandKey, onShortcutsChanged } from '../commandKeys';
import { exportDxf, exportSvg, importFile, openProject, saveProject } from '../files';
import { exportPdf } from '../pdfExport';
import { isHidden, showWindow, toggleWindow } from '../dock';
import { isSnapOn, toggleSnapMaster } from '../editor/snapping';
import { isTauri } from '../machine';
import { openAxisCalDialog } from '../axiscalDialog';
import { openBackgroundDialog } from '../bgDialog';
import { openBarcodeDialog } from '../barcodeDialog';
import { openCalibrateDialog } from '../calibrateDialog';
import { openCheck } from '../checkPanel';
import { openCircularArrayDialog, openGridArrayDialog } from '../arrayDialogs';
import { openContourOffsetDialog } from '../contourOffsetDialog';
import { openFillDialog, openSeriesDialog, openTemplateLibrary } from '../templateDialogs';
import { openFocusTestDialog } from '../focustestDialog';
import { openFontManager } from '../fontManager';
import { openFreehandEditDialog } from '../freehandEditDialog';
import { openGenerator } from '../generators/run';
import { openGridDialog } from '../gridDialog';
import { openHingeDialog } from '../hingeDialog';
import { openJigFillDialog } from '../jigFillDialog';
import { openMaterialTestDialog } from '../materialtest';
import { openMultiLayerDialog } from '../multilayerDialog';
import { openNestDialog } from '../nestDialog';
import { openOutlineDialog } from '../outlineDialog';
import { openPacksDialog } from '../packsDialog';
import { openPassThroughDialog } from '../passThroughDialog';
import { openPathIslandsDialog } from '../pathIslandsDialog';
import { openPatternDialog } from '../patternDialog';
import { openPrintCutDialog } from '../printcutDialog';
import { openQrDialog, openVarTextDialog } from '../qrDialog';
import { openSettings } from '../settings/dialog';
import { openSetupWizard } from '../setupWizard';
import { openShapeBuilderDialog } from '../shapeBuilderDialog';
import { openSlotDialog } from '../slotDialog';
import { openSlotPlacementDialog } from '../slotPlacementDialog';
import { openSyncDialog } from '../syncDialog';
import { openTestPhotoDialog } from '../testphotoDialog';
import { openVectorFitDialog } from '../vectorDialog';
import { openWarpDialog } from '../warpDialog';
import { openWorkpieceDialog } from '../workpieceDialog';
import { stackingActions } from '../editorContext';
import { t } from '../i18n';
import { type KeyCommand, OUTSIDE_DIALOGS, beginShapeBuilder, menuCommands, shortcutCommands, setShortcutCommands } from './commands';
import { showHelp } from './help';
import { openCommandSearch } from '../commandSearch';
import { openWorkspaceDialog } from '../workspaces/ui';
import { showLearnPath } from '../learnPath';
import { openAdjustDialog, openTraceDialog } from './imageDialogs';
import { BOOL_BASE_HINT, REL_ICONS, openBooleanDialog, openCornerDialog, openOffsetDialog } from './pathDialogs';
import { applyTheme, isDark, themeListeners } from './theme';

// ---------- Numerik- und Formleiste, Textleiste ----------

// ---------- Funktionsleisten (anpassbar, siehe toolbars.ts) ----------

export function buildBars(ed: Editor) {
  const n = () => ed.sel.length;
  const sel1 = () => n() >= 1;
  const sel2 = () => n() >= 2;
  const sel3 = () => n() >= 3;
  const F = t('Datei'),
    B = t('Bearbeiten'),
    V = t('Ansicht'),
    A = t('Anordnen'),
    W = t('Werkzeuge'),
    M = t('Formen ändern'),
    I = t('Bilder'),
    S = t('Seiten'),
    L = t('Laser');
  const tool = (id: Tool, icon: string, label: string): Action => ({ id: `tool:${id}`, cat: W, icon, label, run: () => ed.setTool(id), on: () => ed.tool === id });
  const list: Action[] = [
    { id: 'new', cat: F, icon: 'new', label: t('Neues Projekt in neuem Tab'), run: () => (ed.newTab(), applyNewDocDefaults()) },
    { id: 'open', cat: F, icon: 'open', label: t('Öffnen'), run: () => (isTauri() ? void import('../projectOpenDialog').then((m) => m.openProjectWithPreview(ed)) : openProject(ed)) },
    { id: 'save', cat: F, icon: 'save', label: t('Speichern'), run: () => saveProject(ed) },
    { id: 'saveas', cat: F, icon: 'save', label: t('Speichern unter …'), run: () => saveProject(ed, true) },
    { id: 'import', cat: F, icon: 'import', label: t('Importieren: Bilder, SVG, DXF, PDF, AI, LightBurn, 3D-Modelle'), run: () => importFile(ed) },
    { id: 'export', cat: F, icon: 'export', label: t('Als SVG exportieren'), run: () => exportSvg(ed) },
    { id: 'export-dxf', cat: F, icon: 'dxf', short: 'DXF', label: t('Als DXF exportieren'), run: () => exportDxf(ed) },
    { id: 'export-pdf', cat: F, icon: 'pdf', short: 'PDF', label: t('Als PDF exportieren'), run: () => exportPdf(ed, 'pdf') },
    { id: 'export-ai', cat: F, icon: 'ai', short: 'AI', label: t('Als Illustrator-Datei (AI) exportieren'), run: () => exportPdf(ed, 'ai') },
    { id: 'print', cat: F, icon: 'print', label: t('Drucken (Maßstab 1:1)'), run: () => void import('../printDialog').then((m) => m.openPrintDialog(ed)) },
    { id: 'export-3d', cat: F, icon: 'export3d', short: '3D', label: t('Als 3D-Modell (STEP / STL) exportieren'), run: () => void import('../export3d/dialog').then((m) => m.export3d(ed)) },
    { id: 'undo', cat: B, icon: 'undo', label: t('Rückgängig'), run: () => ed.doUndo() },
    { id: 'redo', cat: B, icon: 'redo', label: t('Wiederholen'), run: () => ed.doRedo() },
    { id: 'cut', cat: B, icon: 'cut', label: t('Ausschneiden'), run: () => ed.cut(), enabled: sel1 },
    { id: 'copy', cat: B, icon: 'copy', label: t('Kopieren'), run: () => ed.copy(), enabled: sel1 },
    { id: 'paste', cat: B, icon: 'paste', label: t('Einfügen'), run: () => ed.paste() },
    { id: 'duplicate', cat: B, icon: 'duplicate', short: t('Dupl.'), label: t('Duplizieren'), run: () => ed.duplicate(), enabled: sel1 },
    { id: 'delete', cat: B, icon: 'delete', label: t('Löschen'), run: () => ed.deleteSel(), enabled: sel1 },
    { id: 'selectall', cat: B, icon: 'selectall', short: t('Alle'), label: t('Alles auswählen'), run: () => ed.selectAll() },
    { id: 'tolines', cat: B, icon: 'tolines', label: t('In Pfad umwandeln'), run: () => ed.convertSelToPath(), enabled: sel1 },
    { id: 'closepath', cat: M, icon: 'closepath', short: t('Schließen|Pfad'), label: t('Pfad schließen'), run: () => ed.closeSel(), enabled: sel1 },
    { id: 'join', cat: M, icon: 'join', short: t('Verbinden|Pfade'), label: t('Ausgewählte Formen verbinden'), run: () => ed.joinSel(), enabled: sel2 },
    { id: 'breakapart', cat: M, icon: 'breakapart', short: t('Zerlegen'), label: t('Zerlegen'), run: () => ed.breakApartSel(), enabled: sel1 },
    { id: 'freehand-edit', cat: W, icon:'line', label:t('Freihandpfad bearbeiten …'), run:()=>openFreehandEditDialog(ed), enabled:sel1, on:()=>ed.tool==='freehand-edit' },
    tool('lasso', 'lasso', t('Lasso-Auswahl')),
    { id: 'path-islands', cat: M, icon: 'islands', short: t('Pfadinseln'), label: t('Pfadinseln trennen …'), run: () => openPathIslandsDialog(ed), enabled: sel1 },
    { id: 'reverse', cat: M, icon: 'reverse', short: t('Umkehren'), label: t('Richtung umkehren'), run: () => ed.reverseSel(), enabled: sel1 },
    { id: 'corners', cat: M, icon: 'corners', short: t('Ecken'), label: t('Ecken runden oder fasen …'), run: () => openCornerDialog(ed), enabled: sel1 },
    { id: 'zoomin', cat: V, icon: 'zoomin', label: t('Vergrößern'), run: () => ed.zoomAt(1.25) },
    { id: 'zoomout', cat: V, icon: 'zoomout', label: t('Verkleinern'), run: () => ed.zoomAt(0.8) },
    { id: 'zoompage', cat: V, icon: 'zoompage', label: t('Ganze Seite'), run: () => ed.zoomPage() },
    { id: 'grid', cat: V, icon: 'grid', label: t('Gitter ein-/ausblenden'), run: () => ed.setGrid({ show: !ed.grid.show }), on: () => ed.grid.show },
    { id: 'snap-toggle', cat: V, icon: 'snap', label: t('Fangen ein-/ausschalten (Objekt- und Rasterfang bleiben getrennt einstellbar)'), run: () => toggleSnapMaster(ed), on: () => isSnapOn(ed) },
    { id: 'camera-overlays', cat: V, icon: 'cameraOverlay', label: t('Alle Kameraüberlagerungen anzeigen'), run: () => toggleCameraOverlays(ed), on: cameraOverlaysVisible,
      dyn: () => ({ icon: cameraOverlaysVisible() ? 'cameraOverlay' : 'cameraOverlayOff' }) },
    { id: 'gridsettings', cat: V, icon: 'settings', small: true, label: t('Gitter einstellen …'), run: () => openGridDialog(ed) },
    { id: 'zoomsel', cat: V, icon: 'zoomsel', label: t('Auf Auswahl zoomen'), run: () => ed.zoomSelection(), enabled: sel1 },
    { id: 'view3d', cat: V, icon: 'view3d', label: t('3D-Ansicht: Baugruppen zusammengesteckt ansehen'), run: () => toggleWindow('view3d') },
    { id: 'wire', cat: V, icon: 'wire', short: t('Gefüllt'), label: t('Drahtgitter / Gefüllt'), run: () => ed.setFilled(!ed.filled), on: () => ed.filled },
    {
      id: 'theme', cat: V, icon: 'moon', label: t('Dunkles Design'), run: () => applyTheme(ed, isDark() ? 'light' : 'dark'),
      dyn: () => (isDark() ? { icon: 'sun', label: t('Helles Design') } : { icon: 'moon', label: t('Dunkles Design') }),
    },
    { id: 'group', cat: A, icon: 'group', label: t('Gruppieren'), run: () => ed.group(), enabled: sel2 },
    { id: 'ungroup', cat: A, icon: 'ungroup', label: t('Gruppierung aufheben'), run: () => ed.ungroup(), enabled: sel1 },
    { id: 'mirrorh', cat: A, icon: 'mirrorh', label: t('Horizontal spiegeln'), run: () => ed.mirror(true), enabled: sel1 },
    { id: 'mirrorv', cat: A, icon: 'mirrorv', label: t('Vertikal spiegeln'), run: () => ed.mirror(false), enabled: sel1 },
    { id: 'rotccw', cat: A, icon: 'rotccw', label: t('90° gegen Uhrzeigersinn'), run: () => ed.rotateBy(90), enabled: sel1 },
    { id: 'rotcw', cat: A, icon: 'rotcw', label: t('90° im Uhrzeigersinn'), run: () => ed.rotateBy(-90), enabled: sel1 },
    { id: 'alignl', cat: A, icon: 'alignl', label: t('Links ausrichten'), run: () => ed.align('left'), enabled: sel2 },
    { id: 'alignhc', cat: A, icon: 'alignhc', label: t('Mitten horizontal ausrichten'), run: () => ed.align('hcenter'), enabled: sel2 },
    { id: 'alignr', cat: A, icon: 'alignr', label: t('Rechts ausrichten'), run: () => ed.align('right'), enabled: sel2 },
    { id: 'alignt', cat: A, icon: 'alignt', label: t('Oben ausrichten'), run: () => ed.align('top'), enabled: sel2 },
    { id: 'alignvc', cat: A, icon: 'alignvc', label: t('Mitten vertikal ausrichten'), run: () => ed.align('vcenter'), enabled: sel2 },
    { id: 'alignb', cat: A, icon: 'alignb', label: t('Unten ausrichten'), run: () => ed.align('bottom'), enabled: sel2 },
    { id: 'disth', cat: A, icon: 'disth', label: t('Horizontal verteilen'), run: () => ed.distribute(true), enabled: sel3 },
    { id: 'distv', cat: A, icon: 'distv', label: t('Vertikal verteilen'), run: () => ed.distribute(false), enabled: sel3 },
    tool('select', 'select', t('Auswählen')),
    tool('node', 'node', t('Knoten bearbeiten')),
    tool('line', 'line', t('Linien zeichnen')),
    { id: 'isolate', cat: W, icon: 'isolate', label: t('Auswahl isolieren / Isolation verlassen'), run: () => { if (ed.isolation) ed.leaveIsolation(); else ed.isolateSelection(); }, enabled: () => !!ed.isolation || canEnterIsolation(ed), on: () => !!ed.isolation, dyn: () => ed.isolation ? { icon: 'isolateExit', label: t('Isolation verlassen') } : { icon: 'isolate', label: t('Auswahl isolieren') } },
    { id: 'vectorfit', cat: W, icon: 'vectorfit', label: t('Ausgewählte Pfade vereinfachen / glätten…'), run: () => openVectorFitDialog(ed), enabled: () => ed.vectorFitTargets().length > 0 },
    { id: 'shape-builder', cat: W, icon: 'shapeBuilder', label: t('Formerstellung …'), run: () => beginShapeBuilder(ed), enabled: sel1, on: () => ed.tool === 'builder' },
    { id: 'shape-builder-guided', cat: W, icon: 'shapeBuilder', label: t('Geführte Formerstellung …'), run: () => openShapeBuilderDialog(ed), enabled: sel1 },
    tool('pencil', 'pencil', t('Freihand / Bleistift: Ziehen zeichnet einen angepassten Bézierpfad')),
  tool('shaper', 'shaper', t('Shaper: Geste formt Grundform, umfährt zum Vereinen, kreuzt zum Abziehen')),
    tool('curvature', 'curve', t('Kurven zeichnen: Klicken setzt Ecken, Ziehen formt Kurven')),
    tool('arc', 'arc', t('Bogen zeichnen: Mitte, Radius und Winkel oder drei Punkte')),
    tool('rect', 'rect', t('Rechteck')),
    tool('ellipse', 'ellipse', t('Ellipse')),
    tool('polygon', 'polygon', t('Polygon')),
    tool('text', 'text', t('Text')),
    tool('trim', 'trim', t('Formen trimmen: Abschnitte bis zum nächsten Schnittpunkt anklicken und entfernen')),
    tool('extend', 'extend', t('Formen verlängern: offenes Ende anklicken und bis zur nächsten Kante verlängern (Tab: Kandidat, M: tangential/Bogen)')),
    tool('start', 'startpoint', t('Startpunkt setzen: Knoten oder Kante anklicken, wo der Schnitt beginnt (Shift: Richtung umkehren)')),
    tool('measure', 'measure', t('Messen: Abstand, Winkel, Radius und Durchmesser')),
    ...REL_MODES.map((m): Action => ({
      id: `rel:${m}`, cat: A, icon: REL_ICONS[m], label: `${REL_LABELS[m]}: ${REL_HINTS[m]}`, short: REL_LABELS[m],
      run: () => ed.startRelation(m), on: () => ed.tool === 'relate' && ed.relMode === m,
    })),
    tool('joint', 'joint', t('Verbindung: Fingerzinken, Zapfen, Überblattung, Schnapp-, Haken-, Keil- oder T-Slot-Verbindung auf Kanten anwenden (Fingerzinken und Zapfen auch an Kurven)')),
    tool('fillet', 'corners', t('Kanten verrunden/fasen: zwei Kanten wählen, Runden/Innenrunden/Fasen mit Vorschau als Kantensätze')),
    {
      id: 'lidhinge', cat: W, icon: 'lidhinge', label: t('Scharnier für Deckel: Oberkante der Rückwand und Hinterkante des Deckels anklicken; erzeugt Knöchel, Schlitze und Stiftlöcher'),
      run: () => ed.startHingeTool(), on: () => ed.tool === 'joint' && ed.jointHingeMode,
    },
    { id: 'sketch', cat: W, icon: 'sketch', label: t('Neue Skizze: Linien, Kreise und Bögen mit Beziehungen und Bemaßungen'), run: () => void ed.newSketch(), on: () => ed.tool === 'sketch' },
    { id: 'sketchconv', cat: W, icon: 'sketchconv', label: t('Gewählte Formen in eine Skizze umwandeln (Beziehungen und Maße setzen)'), run: () => void ed.convertSelToSketch(), enabled: sel1 },
    { id: 'qr', cat: W, icon: 'qr', label: t('QR-Code erstellen'), run: () => openQrDialog(ed) },
    { id: 'barcode', cat: W, icon: 'barcode', label: t('Strichcode erstellen (Code 128, EAN, UPC, Code 39, ITF)'), run: () => openBarcodeDialog(ed) },
    // One action per registered generator (Generator.tile); the toolbox shows the same ones as tiles
    ...GENERATORS.filter((g) => g.tile).map((g) => ({ id: g.id, cat: W, icon: g.icon, label: g.tile!.text(t).action, run: () => openGenerator(ed, g) })),
    { id: 'multilayer', cat: W, icon: 'stack', label: t('Mehrlagenarbeit aus den ausgewählten Formen erstellen oder bearbeiten'), run: () => openMultiLayerDialog(ed), enabled: sel1 },
    { id: 'vartext', cat: W, icon: 'vartext', short: t('Var. Text'), label: t('Variabler Text …'), run: () => openVarTextDialog(ed) },
    { id: 'textpath', cat: W, icon: 'textpath', short: t('Auf Pfad'), label: t('Text auf Pfad'), run: () => ed.applyPathToText(), enabled: sel2 },
    {
      id: 'union', cat: M, icon: 'union', label: t('Vereinen: alle gewählten Formen verschmelzen, eine Gruppe oder ein Text auch mit sich selbst'),
      run: () => ed.booleanSel('union'), enabled: () => sel2() || (n() === 1 && ['group', 'text'].includes(ed.sel[0].shape.kind)),
    },
    {
      id: 'subtract', cat: M, icon: 'subtract', label: t('Abziehen'), run: () => ed.booleanSel('subtract'), enabled: sel2,
      dyn: () => ({ label: `${t('Abziehen')}: ${BOOL_BASE_HINT[ed.boolBase]}${ed.boolKeep ? t(' (Originale bleiben)') : ''}` }),
    },
    { id: 'intersect', cat: M, icon: 'intersect', label: t('Schnittmenge: nur die gemeinsame Fläche behalten'), run: () => ed.booleanSel('intersect'), enabled: sel2 },
    { id: 'boolopts', cat: M, icon: 'settings', small: true, label: t('Boolesche Optionen: Basis und Originale behalten'), run: () => openBooleanDialog(ed) },
    { id: 'outline', cat: M, icon: 'outline', label: t('Außenkontur und Inseln ableiten …'), run: () => void openOutlineDialog(ed), enabled: sel1 },
    { id: 'offset', cat: M, icon: 'offset', label: t('Offset'), run: () => openOffsetDialog(ed), enabled: sel1 },
    { id: 'warp', cat: M, icon: 'warp', label: t('Verformen: Formen, Text und Bilder biegen, wölben oder perspektivisch verzerren'), run: () => openWarpDialog(ed), enabled: sel1 },
    { id: 'fx', cat: M, icon: 'fx', label: t('Live-Effekte: Offset, Ecken, Verformen, Hülle und mehr, jederzeit änderbar'), run: () => showWindow('fx') },
    { id: 'gridarray', cat: M, icon: 'gridArray', label: t('Rasterarray: Auswahl in Spalten und Zeilen kopieren'), run: () => openGridArrayDialog(ed), enabled: sel1 },
    { id: 'circarray', cat: M, icon: 'circArray', label: t('Kreisarray: Auswahl im Kreis um einen Mittelpunkt kopieren'), run: () => openCircularArrayDialog(ed), enabled: sel1 },
    { id: 'nest', cat: M, icon: 'nest', label: t('Verschachteln: Auswahl mit ihren echten Konturen platzsparend auf Bett, Material oder Reststück legen'), run: () => openNestDialog(ed), enabled: sel1 },
    { id: 'hinge', cat: M, icon: 'hinge', label: t('Biegeschnitte (Living Hinge): gewählte Form mit einem Schnittmuster füllen, damit sich die Platte dort biegen lässt'), run: () => openHingeDialog(ed) },
    { id: 'patternfill', cat: M, icon: 'pattern', label: t('Muster füllen: gewählte Form mit einem nahtlosen Muster aus Vektoren füllen'), run: () => openPatternDialog(ed), enabled: sel1 },
    { id: 'adjust', cat: I, icon: 'adjust', label: t('Bild anpassen …'), run: () => openAdjustDialog(ed), enabled: () => ed.selImages().length > 0 },
    { id: 'trace', cat: I, icon: 'trace', label: t('Bild nachzeichnen'), run: () => openTraceDialog(ed), enabled: () => ed.selImages().length > 0 },
    { id: 'imageedit', cat: I, icon: 'imageedit', short: t('Bild bearb.'), label: EDIT_TITLE(), run: () => runImageEdit(ed), enabled: () => cropDraftEnabled(ed) },
    { id: 'addpage', cat: S, icon: 'addpage', short: t('+ Seite'), label: t('Neue Seite'), run: () => ed.addPage() },
    { id: 'prevpage', cat: S, icon: 'up', label: t('Vorherige Seite'), run: () => ed.setPage(ed.doc.page - 1), enabled: () => ed.doc.page > 0 },
    { id: 'nextpage', cat: S, icon: 'down', label: t('Nächste Seite'), run: () => ed.setPage(ed.doc.page + 1), enabled: () => ed.doc.page < ed.doc.pages.length - 1 },
    { id: 'check', cat: L, icon: 'check', label: t('Konstruktion prüfen: doppelte Linien, offene Umrisse, schmale Stege, kleine Ausschnitte, Passungen, Steckbarkeit und Arbeitsbereich'), run: () => openCheck() },
    { id: 'preview', cat: L, icon: 'preview', label: t('Vorschau'), run: () => openPreview(ed) },
    { id: 'start', cat: L, icon: 'play', label: t('Job starten'), run: () => startJob(ed) },
    { id: 'frame', cat: L, icon: 'frame', label: t('Rahmen: Rechteck um den Job abfahren'), run: () => frameJob(ed, false) },
    { id: 'contour', cat: L, icon: 'contour', label: t('Kontur-Rahmen: Umriss des Jobs abfahren'), run: () => frameJob(ed, true) },
    { id: 'framerepeat', cat: L, icon: 'frame', label: t('Rahmen wiederholen: Rahmen und Kontur laufen in einer Schleife, bis man sie erneut anklickt oder stoppt'), run: toggleFrameRepeat, on: () => device.frameRepeat },
    { id: 'laserpos', cat: L, icon: 'target', label: t('Laser positionieren: Klick auf die Arbeitsfläche fährt den Laser dorthin'), run: () => togglePositionPick(ed), on: () => isPositionPick(ed) },
    { id: 'gcode', cat: L, icon: 'gcode', label: t('G-Code speichern'), run: () => saveGCode(ed) },
    { id: 'setup', cat: L, icon: 'setup', short: t('Einrichten'), label: t('Laser einrichten: Schritt für Schritt von der Verbindung bis zum ersten Testauftrag'), run: () => openSetupWizard(ed) },
    { id: 'materialtest', cat: L, icon: 'mattest', short: t('Test'), label: t('Materialtest …'), run: () => openMaterialTestDialog(ed) },
    { id: 'testphoto', cat: L, icon: 'testphoto', short: t('Auswerten'), label: t('Materialtest auswerten: Foto des gelaserten Tests laden und die beste Zelle anklicken'), run: () => openTestPhotoDialog(ed) },
    { id: 'focustest', cat: L, icon: 'focus', short: t('Fokus'), label: t('Fokustest: richtigen Abstand zwischen Laserkopf und Material finden'), run: () => openFocusTestDialog(ed) },
    { id: 'printcut', cat: L, icon: 'printcut', short: t('Print and Cut'), label: t('Print and Cut: gedrucktes Blatt an Passermarken einmessen und passgenau schneiden'), run: () => openPrintCutDialog(ed) },
    { id: 'passthrough', cat: L, icon: 'passthrough', short: t('Durchschub'), label: t('Durchschubmodus: lange Werkstücke in Abschnitten lasern und dazwischen weiterschieben'), run: () => openPassThroughDialog(ed) },
    { id: 'calibrate', cat: L, icon: 'calibrate', short: t('Passung'), label: t('Passung kalibrieren: Schnittfuge und Steckspiel für ein Material ermitteln'), run: () => openCalibrateDialog(ed) },
    { id: 'axiscal', cat: L, icon: 'axiscal', short: t('Achsen'), label: t('Achsen kalibrieren: Messmuster lasern, nachmessen und Schritte je mm sowie Rechtwinkligkeit prüfen'), run: () => openAxisCalDialog(ed) },
    { id: 'devsettings', cat: L, icon: 'devsettings', label: t('Geräteeinstellungen'), run: () => openDeviceDialog(ed) },
    { id: 'devices', cat: L, icon: 'devices', short: t('Geräte'), label: t('Geräte …'), run: () => openDevicesDialog(ed) },
    { id: 'rotary', cat: L, icon: 'rotary', short: t('Rotary'), label: t('Drehachse (Rotary) …'), run: () => openRotaryDialog() },
    { id: 'slots', cat: M, icon: 'slots', label: t('Schlitze an Materialdicke anpassen …'), run: () => openSlotDialog(ed) },
    { id: 'slotplace', cat: M, icon: 'slots', label: t('Schlitze / Ausklinkungen platzieren …'), run: () => openSlotPlacementDialog(ed), enabled: () => n() === 1 },
    { id: 'contouroffset', cat: M, icon: 'offset', label: t('Lokaler Konturversatz …'), run: () => openContourOffsetDialog(ed), enabled: () => n() > 0 },
    { id: 'jigfill', cat: A, icon: 'jigfill', label: t('Auf Jig-Fächer legen: gewähltes Design in jedes Fach eines Jigs kopieren, auf Wunsch mit Seriennummer je Fach'), run: () => openJigFillDialog(ed), enabled: sel1 },
    { id: 'workpiece', cat: A, icon: 'workpiece', label: t('Auf Werkstücke übertragen (Kamera) …'), run: () => openWorkpieceDialog(ed), enabled: sel1 },
    { id: 'bgremove', cat: I, icon: 'bgremove', label: t('Hintergrund entfernen …'), run: () => openBackgroundDialog(ed), enabled: () => ed.selImages().length > 0 },
    { id: 'series', cat: F, icon: 'series', label: t('Serie aus Tabelle (CSV) …'), run: () => openSeriesDialog(ed) },
    { id: 'newtemplate', cat: F, icon: 'template', label: t('Neu aus Vorlage …'), run: () => openTemplateLibrary(ed) },
    { id: 'filltemplate', cat: F, icon: 'filltemplate', label: t('Vorlage ausfüllen …'), run: () => openFillDialog(ed) },
    { id: 'packs', cat: F, icon: 'packs', label: t('Erweiterungen …'), run: () => openPacksDialog(ed.doc) },
    { id: 'sync', cat: F, icon: 'sync', label: t('Einstellungen übertragen …'), run: () => openSyncDialog(ed) },
    { id: 'preferences', cat: F, icon: 'settings', label: t('Einstellungen …'), run: () => void openSettings() },
    { id: 'fonts', cat: F, icon: 'fonts', short: t('Schriften'), label: t('Schriften: Google Fonts laden, eigene Schriften und Favoriten verwalten'), run: () => openFontManager(ed) },
    { id: 'apps', cat: W, icon: 'apps', label: t('Werkzeugkasten: alle Generatoren und Werkzeuge mit Suche'), run: () => toggleWindow('apps'), on: () => !isHidden('apps') },
    { id: 'cmdsearch', cat: t('Hilfe'), icon: 'search', label: t('Befehl suchen: alle Funktionen, auch ausgeblendete'), run: () => openCommandSearch() },
    { id: 'workspaces', cat: V, icon: 'workspace', label: t('Arbeitsbereiche verwalten'), run: () => openWorkspaceDialog() },
    { id: 'learnpath', cat: t('Hilfe'), icon: 'learn', label: t('Lernpfad „Erste Gravur“'), run: () => showLearnPath() },
    // Knopfgruppen: ein Knopf für die zuletzt benutzte Aktion, der Pfeil daneben zeigt die übrigen
    { id: 'grp:select', cat: W, label: t('Auswählen (Gruppe)'), items: ['tool:select', 'tool:lasso'], run: () => {} },
    { id: 'grp:draw', cat: W, label: t('Zeichnen (Gruppe)'), items: ['tool:line', 'tool:pencil', 'tool:curvature', 'tool:arc'], run: () => {} },
    { id: 'grp:transform', cat: A, label: t('Spiegeln und drehen (Gruppe)'), items: ['mirrorh', 'mirrorv', 'rotccw', 'rotcw'], run: () => {} },
    { id: 'grp:align', cat: A, label: t('Ausrichten und verteilen (Gruppe)'), items: ['alignl', 'alignhc', 'alignr', 'alignt', 'alignvc', 'alignb', 'disth', 'distv'], run: () => {} },
    { id: 'grp:zoom', cat: V, label: t('Zoom (Gruppe)'), items: ['zoompage', 'zoomsel', 'zoomin', 'zoomout'], run: () => {} },
    { id: 'grp:bool', cat: M, label: t('Boolesche Operationen (Gruppe)'), items: ['union', 'subtract', 'intersect', 'shape-builder', 'shape-builder-guided', 'boolopts'], run: () => {} },
    { id: 'grp:gen', cat: W, label: t('Generatoren (Gruppe)'), items: GENERATORS.filter((g) => g.tile).map((g) => g.id), run: () => {} },
    { id: 'grp:array', cat: M, label: t('Arrays (Gruppe)'), items: ['gridarray', 'circarray'], run: () => {} },
    { id: 'grp:relate', cat: A, label: t('Beziehungen (Gruppe)'), items: REL_MODES.map((m) => `rel:${m}`), run: () => {} },
    { id: 'grp:path', cat: M, label: t('Pfad-Werkzeuge (Gruppe)'), items: ['tool:trim', 'tool:extend', 'tool:start', 'closepath', 'join', 'breakapart', 'reverse', 'tool:fillet', 'vectorfit'], run: () => {} },
    { id: 'grp:contour', cat: M, label: t('Kontur (Gruppe)'), items: ['offset', 'outline', 'contouroffset'], run: () => {} },
  ];
  for (const a of list) a.shortcut = () => commandKey(a.id);
  initToolbars(
    list,
    {
      main: [
        'new', 'open', 'save', 'import', 'export', SEP, 'undo', 'redo', SEP, 'cut', 'copy', 'paste', 'delete', SEP,
        'grp:zoom', 'view3d', 'camera-overlays', 'control:snap-options', SEP, 'devsettings', 'check', 'preview', SEP,
        'group', 'ungroup', 'isolate', 'grp:transform', 'tolines', SEP, 'grp:align', SEP, 'theme',
      ],
      tools: [
        'grp:select', 'tool:node', SEP, 'grp:draw', 'tool:shaper', 'tool:rect', 'tool:ellipse', 'tool:polygon', 'tool:text', SEP,
        'grp:bool', 'grp:contour', 'grp:path', 'grp:array', SEP, 'grp:relate', 'tool:measure', SEP, 'apps',
      ],
    },
    // Gespeicherte Leisten von vor den Knopfgruppen: die alten Standardfolgen durch die Gruppe ersetzen
    [
      [['zoomin', 'zoomout', 'zoompage', 'zoomsel'], 'grp:zoom'],
      [['mirrorh', 'mirrorv', 'rotccw', 'rotcw'], 'grp:transform'],
      [['alignl', 'alignhc', 'alignr', 'alignt', 'alignvc', 'alignb', 'disth', 'distv'], 'grp:align'],
      [['union', 'subtract', 'intersect', 'boolopts'], 'grp:bool'],
      [['tool:trim', 'tool:extend', 'tool:start'], 'grp:path'],
      [['gridarray', 'circarray'], 'grp:array'],
    ],
  );
  let frame = 0;
  ed.on(() => (frame ||= requestAnimationFrame(() => ((frame = 0), refreshBars()))));
  themeListeners.add(refreshBars);
  onShortcutsChanged(refreshBars);
  // Tastenkürzel (#453): jede Aktion der Leisten, dazu die Reihenfolge und die Übersicht
  const stack = (id: string) => () => stackingActions(ed).find((a) => a.id === id);
  setShortcutCommands([
    ...list.filter((a) => !a.items),
    ...stackingActions(ed).map(({ id, label }): KeyCommand => ({ id, cat: A, label, run: () => void stack(id)()?.run(), enabled: () => stack(id)()?.enabled !== false })),
    { id: 'help', cat: t('Hilfe'), label: t('Tastenkürzel'), run: () => showHelp() },
  ]);
  const byId = new Map(shortcutCommands.map((a) => [a.id, a]));
  ed.onCommandKey = (e) => {
    const id = commandFor(e);
    const action = id ? byId.get(id) : undefined;
    if (!id || !action) return false;
    // Wie bisher: Neu, Öffnen und Speichern nicht über einem offenen Dialog
    if (OUTSIDE_DIALOGS.has(id) && document.querySelector('dialog[open]')) return false;
    // Mit Ctrl oder Alt wie im Menü: was das Menü anbietet, läuft immer (die Befehle melden selbst, wenn die Auswahl
    // fehlt; Alt+J verbindet auch einen einzelnen Pfad). Sonst gilt die Verfügbarkeit der Leisten: eine Taste ohne
    // Ctrl geht dann weiter, mit Ctrl wird sie trotzdem verbraucht (kein Browser-Kürzel).
    const ctrl = e.ctrlKey || e.metaKey;
    if (!(menuCommands.has(id) && (ctrl || e.altKey)) && action.enabled?.() === false) {
      if (ctrl) e.preventDefault();
      return ctrl;
    }
    e.preventDefault();
    action.run();
    return true;
  };
}
