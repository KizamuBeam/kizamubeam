// Main menu.
import symbolDark from '../assets/brand/symbol-64-dark.png';
import symbolLight from '../assets/brand/symbol-64.png';
import { $, h } from '../dom';
import { BarKey, barNames, isBarHidden, openToolbarDialog, showAllBars, toggleBar } from '../toolbars';
import { EDIT_TITLE, runImageEdit } from '../imageCropUi';
import { Editor } from '../editor';
import { REL_LABELS, REL_MODES } from '../relations';
import { applyNewDocDefaults, device, frameJob, openDeviceDialog, openDevicesDialog, openPreview, openRotaryDialog, saveGCode, startJob, toggleFrameRepeat } from '../laser';
import { cameraOverlaysVisible, toggleCameraOverlays } from '../cameraOverlayVisibility';
import { canEnterIsolation } from '../isolation';
import { closeTabAsk } from '../tabsBar';
import { commandKey } from '../commandKeys';
import { exportDxf, exportSvg, importFile, openProject, saveProcessedBitmap, saveProject } from '../files';
import { exportPdf } from '../pdfExport';
import { flushAutosave } from '../autosaveStore';
import { isHidden, resetLayout, showWindow, toggleWindow, windowList } from '../dock';
import { isTauri } from '../machine';
import { langPref, t, LANGUAGES } from '../i18n';
import { loadGroupedTabs, loadTabPages, saveGroupedTabs, saveTabPages } from '../editor/tabs';
import { openAddSelectionDialog } from '../libraryPanel';
import { openAgentDialog } from '../agentui';
import { openAppsPanel } from '../appsPanel';
import { openAxisCalDialog } from '../axiscalDialog';
import { openBackgroundDialog } from '../bgDialog';
import { openCalibrateDialog } from '../calibrateDialog';
import { openCheck } from '../checkPanel';
import { openCircularArrayDialog, openGridArrayDialog } from '../arrayDialogs';
import { openContourOffsetDialog } from '../contourOffsetDialog';
import { openFillDialog, openSaveTemplateDialog, openSeriesDialog, openTemplateLibrary } from '../templateDialogs';
import { openFocusTestDialog } from '../focustestDialog';
import { openFontManager } from '../fontManager';
import { openFreehandEditDialog } from '../freehandEditDialog';
import { openGridDialog } from '../gridDialog';
import { openHostSyncDialog } from '../remote';
import { openMaterialTestDialog } from '../materialtest';
import { openNestDialog } from '../nestDialog';
import { openOutlineDialog } from '../outlineDialog';
import { openPacksDialog } from '../packsDialog';
import { openPathIslandsDialog } from '../pathIslandsDialog';
import { openRemoteHostDialog, openRemoteJobsDialog } from '../remoteHost';
import { openSettings } from '../settings/dialog';
import { openSetupWizard } from '../setupWizard';
import { openShapeBuilderDialog } from '../shapeBuilderDialog';
import { openShowIfDialog } from '../paramsPanel';
import { openSlotPlacementDialog } from '../slotPlacementDialog';
import { openSyncDialog } from '../syncDialog';
import { openTestPhotoDialog } from '../testphotoDialog';
import { openUpdateDialog } from '../updateDialog';
import { openVarTextDialog } from '../qrDialog';
import { openVectorFitDialog } from '../vectorDialog';
import { openWarpDialog } from '../warpDialog';
import { bakeVarText, beginShapeBuilder, changeLanguage, menuCommands } from './commands';
import { showAbout, showHelp } from './help';
import { openAdjustDialog, openTraceDialog } from './imageDialogs';
import { openBooleanDialog, openCloseDialog, openCornerDialog, openOffsetDialog } from './pathDialogs';
import { applyTheme, isDark, themeListeners, themeMode } from './theme';
import { isVisible } from '../workspaces';
import { openWorkspaceDialog, resetWorkspaceAsk, saveWorkspaceAsAsk } from '../workspaces/ui';
import { openCommandSearch, registerCommand } from '../commandSearch';
import { showLearnPath } from '../learnPath';

// ---------- Menü ----------

/** command: Kennung für das Tastenkürzel (commandKeys.ts), leer = keins; checked: Häkchen; enabled/visible: beim Öffnen prüfen; sub: Untermenü;
 *  key: workspace key (workspaces/tags.ts) for entries without a command; with a command the command is the key */
type MenuItem = [label: string, command: string, action: () => void, checked?: () => boolean, enabled?: () => boolean, visible?: () => boolean, key?: string] | { sub: string; items: MenuItem[] } | 'sep';
const _ = undefined;

/** Fenster schließen (X): eine große Sicherung wird im Hintergrund geschrieben und muss vorher fertig sein */
export async function saveOnClose(ed: Editor): Promise<void> {
  if (!isTauri()) return;
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  await getCurrentWindow().onCloseRequested(async () => {
    try {
      ed.saveNow();
      // Nie länger als 5 s: das Fenster muss sich immer schließen lassen
      await Promise.race([flushAutosave(), new Promise((r) => setTimeout(r, 5000))]);
    } catch (e) {
      console.warn('autosave', e);
    }
  });
}

async function exitApp(ed: Editor): Promise<void> {
  if (!isTauri()) return;
  ed.saveNow();
  await flushAutosave();
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  await getCurrentWindow().close();
}

export function buildMenu(ed: Editor) {
  const menus: [string, MenuItem[]][] = [
    [t('Datei'), [
      [t('Neu'), 'new', () => (ed.newTab(), applyNewDocDefaults())],
      [t('Neu aus Vorlage …'), 'newtemplate', () => openTemplateLibrary(ed)],
      [t('Öffnen mit Vorschau …'), 'open', () => void import('../projectOpenDialog').then((m) => m.openProjectWithPreview(ed)), undefined, undefined, () => isTauri()],
      [t('Öffnen …'), '', () => openProject(ed)],
      [t('Speichern'), 'save', () => saveProject(ed)],
      [t('Speichern unter …'), 'saveas', () => saveProject(ed, true)],
      [t('Tab schließen'), '', () => void closeTabAsk(ed)],
      'sep',
      [t('Als Vorlage speichern …'), '', () => openSaveTemplateDialog(ed), _, _, _, 'savetemplate'],
      [t('Vorlage ausfüllen …'), 'filltemplate', () => openFillDialog(ed)],
      [t('Serie aus Tabelle (CSV) …'), 'series', () => openSeriesDialog(ed)],
      'sep',
      [t('Importieren …'), 'import', () => importFile(ed)],
      { sub: t('Exportieren'), items: [
        [t('Als SVG exportieren …'), 'export', () => exportSvg(ed)],
        [t('Als DXF exportieren …'), 'export-dxf', () => exportDxf(ed)],
        [t('Als PDF exportieren …'), 'export-pdf', () => exportPdf(ed, 'pdf')],
        [t('Als Illustrator-Datei (AI) exportieren …'), 'export-ai', () => exportPdf(ed, 'ai')],
        [t('Als 3D-Modell (STEP / STL) exportieren …'), 'export-3d', () => void import('../export3d/dialog').then((m) => m.export3d(ed))],
      ] },
      [t('Bearbeitetes Bild speichern …'), '', () => saveProcessedBitmap(ed), _, _, _, 'savebitmap'],
      'sep',
      [t('Drucken …'), 'print', () => void import('../printDialog').then((m) => m.openPrintDialog(ed))],
      'sep',
      [t('Schriften …'), 'fonts', () => openFontManager(ed)],
      [t('Erweiterungen …'), 'packs', () => openPacksDialog(ed.doc)],
      [t('Einstellungen übertragen …'), 'sync', () => openSyncDialog(ed)],
      [t('KI-Agenten (MCP) …'), '', () => openAgentDialog(ed), _, _, _, 'agents'],
      ...(isTauri() ? ['sep' as const, [t('Beenden'), '', () => void exitApp(ed)] as MenuItem] : []),
    ]],
    [t('Bearbeiten'), [
      [t('Rückgängig'), 'undo', () => ed.doUndo()],
      [t('Wiederholen'), 'redo', () => ed.doRedo()],
      'sep',
      [t('Ausschneiden'), 'cut', () => ed.cut()],
      [t('Kopieren'), 'copy', () => ed.copy()],
      [t('Einfügen'), 'paste', () => ed.paste()],
      [t('An Originalposition einfügen'), 'paste-in-place', () => ed.paste(0)],
      [t('Duplizieren'), 'duplicate', () => ed.duplicate()],
      [t('Löschen'), 'delete', () => ed.deleteSel()],
      'sep',
      [t('Alles auswählen'), 'selectall', () => ed.selectAll()],
      [t('In Pfad umwandeln'), 'tolines', () => ed.convertSelToPath()],
      'sep',
      [t('Sichtbar, wenn …'), '', () => openShowIfDialog(ed, ed.sel), _, _, _, 'showif'],
      [t('Zur Bibliothek hinzufügen …'), '', () => openAddSelectionDialog(ed)],
      'sep',
      [t('Einstellungen …'), 'preferences', () => void openSettings()],
    ]],
    [t('Werkzeuge'), [
      [t('Werkzeugkasten …'), '', () => openAppsPanel()],
      'sep',
      [t('Auswählen'), 'tool:select', () => ed.setTool('select')],
      [t('Knoten bearbeiten'), 'tool:node', () => ed.setTool('node')],
      'sep',
      [t('Linien zeichnen'), 'tool:line', () => ed.setTool('line')],
      [t('Freihand / Bleistift'), 'tool:pencil', () => ed.setTool('pencil')],
      [t('Shaper'), 'tool:shaper', () => ed.setTool('shaper')],
      [t('Kurvenpfad zeichnen'), 'tool:curvature', () => ed.setTool('curvature')],
      [t('Bogen zeichnen'), 'tool:arc', () => ed.setTool('arc')],
      [t('Auswahl isolieren'), '', () => ed.isolateSelection(), undefined, () => canEnterIsolation(ed), _, 'isolate'],
      [t('Isolation verlassen'), '', () => ed.leaveIsolation(), undefined, () => !!ed.isolation, () => !!ed.isolation, 'isolate'],
      [t('Pfade vereinfachen / glätten…'), 'vectorfit', () => openVectorFitDialog(ed)],
      [t('Formerstellung …'), 'shape-builder', () => beginShapeBuilder(ed)],
      [t('Geführte Formerstellung …'), 'shape-builder-guided', () => openShapeBuilderDialog(ed)],
      [t('Schlitze / Ausklinkungen platzieren …'), 'slotplace', () => openSlotPlacementDialog(ed)],
      [t('Rechteck'), 'tool:rect', () => ed.setTool('rect')],
      [t('Ellipse'), 'tool:ellipse', () => ed.setTool('ellipse')],
      [t('Polygon'), 'tool:polygon', () => ed.setTool('polygon')],
      [t('Text'), 'tool:text', () => ed.setTool('text')],
      [t('Messen'), 'tool:measure', () => ed.setTool('measure')],
      'sep',
      { sub: t('Boolesche Operationen'), items: [
        [t('Vereinen'), 'union', () => ed.booleanSel('union')],
        [t('Abziehen'), 'subtract', () => ed.booleanSel('subtract')],
        [t('Vordere vom hinteren abziehen'), '', () => ed.booleanSel('subtract', 'back'), _, _, _, 'subtract'],
        [t('Hintere vom vorderen abziehen'), '', () => ed.booleanSel('subtract', 'front'), _, _, _, 'subtract'],
        [t('Schnittmenge'), 'intersect', () => ed.booleanSel('intersect')],
        'sep',
        [t('Boolesche Optionen …'), 'boolopts', () => openBooleanDialog(ed)],
      ] },
      [t('Außenkontur und Inseln ableiten …'), 'outline', () => void openOutlineDialog(ed)],
      [t('Offset …'), 'offset', () => openOffsetDialog(ed)],
      [t('Lokaler Konturversatz …'), 'contouroffset', () => openContourOffsetDialog(ed)],
      [t('Verformen …'), 'warp', () => openWarpDialog(ed)],
      [t('Live-Effekte …'), 'fx', () => showWindow('fx')],
      { sub: t('Pfad'), items: [
        [t('Pfad schließen'), 'closepath', () => ed.closeSel()],
        [t('Pfade mit Toleranz schließen …'), '', () => openCloseDialog(ed), _, _, _, 'closepath'],
        [t('Ausgewählte Formen verbinden'), 'join', () => ed.joinSel()],
        [t('Zerlegen'), 'breakapart', () => ed.breakApartSel()],
        [t('Freihandpfad bearbeiten …'), 'freehand-edit', () => openFreehandEditDialog(ed)],
        [t('Lasso-Auswahl'), 'tool:lasso', () => ed.setTool('lasso')],
        [t('Pfadinseln trennen …'), 'path-islands', () => openPathIslandsDialog(ed)],
        [t('Richtung umkehren'), 'reverse', () => ed.reverseSel()],
        [t('Ecken runden oder fasen …'), 'corners', () => openCornerDialog(ed)],
        'sep',
        [t('Formen trimmen'), 'tool:trim', () => ed.setTool('trim')],
        [t('Formen verlängern'), 'tool:extend', () => ed.setTool('extend')],
        [t('Startpunkt setzen'), 'tool:start', () => ed.setTool('start')],
        'sep',
        [t('Mittelpunkte markieren'), '', () => ed.markCentersSel(), _, _, _, 'markcenters'],
      ] },
      { sub: t('Array'), items: [
        [t('Rasterarray …'), 'gridarray', () => openGridArrayDialog(ed)],
        [t('Kreisarray …'), 'circarray', () => openCircularArrayDialog(ed)],
      ] },
      'sep',
      { sub: t('Textfunktionen'), items: [
        [t('Text auf Pfad'), 'textpath', () => ed.applyPathToText()],
        [t('Text vom Pfad lösen'), '', () => ed.removePathFromText(), _, _, _, 'textpath'],
        'sep',
        [t('Variabler Text …'), 'vartext', () => openVarTextDialog(ed)],
        [t('Variablen Text festschreiben'), '', () => bakeVarText(ed), _, _, _, 'vartext'],
      ] },
      { sub: t('Bild'), items: [
        [t('Bild anpassen …'), 'adjust', () => openAdjustDialog(ed)],
        [t('Bild nachzeichnen …'), 'trace', () => openTraceDialog(ed)],
        [t('Hintergrund entfernen …'), 'bgremove', () => openBackgroundDialog(ed)],
        [EDIT_TITLE(), 'imageedit', () => runImageEdit(ed)],
        [t('Bild zuschneiden'), '', () => ed.cropImageSel(false), _, _, _, 'imageedit'],
        [t('Maske auf Bild anwenden'), '', () => ed.cropImageSel(true), _, _, _, 'imageedit'],
      ] },
    ]],
    [t('Anordnen'), [
      [t('Gruppieren'), 'group', () => ed.group()],
      [t('Gruppierung aufheben'), 'ungroup', () => ed.ungroup()],
      'sep',
      { sub: t('Spiegeln und drehen'), items: [
        [t('Horizontal spiegeln'), 'mirrorh', () => ed.mirror(true)],
        [t('Vertikal spiegeln'), 'mirrorv', () => ed.mirror(false)],
        'sep',
        [t('90° im Uhrzeigersinn'), 'rotcw', () => ed.rotateBy(-90)],
        [t('90° gegen Uhrzeigersinn'), 'rotccw', () => ed.rotateBy(90)],
      ] },
      { sub: t('Ausrichten und verteilen'), items: [
        [t('Links ausrichten'), 'alignl', () => ed.align('left')],
        [t('Rechts ausrichten'), 'alignr', () => ed.align('right')],
        [t('Oben ausrichten'), 'alignt', () => ed.align('top')],
        [t('Unten ausrichten'), 'alignb', () => ed.align('bottom')],
        [t('Mitten horizontal'), 'alignhc', () => ed.align('hcenter')],
        [t('Mitten vertikal'), 'alignvc', () => ed.align('vcenter')],
        'sep',
        [t('Horizontal verteilen'), 'disth', () => ed.distribute(true)],
        [t('Vertikal verteilen'), 'distv', () => ed.distribute(false)],
      ] },
      { sub: t('Reihenfolge'), items: ([['front', t('Ganz nach vorne')], ['forward', t('Eine Ebene nach vorne')],
        ['backward', t('Eine Ebene nach hinten')], ['back', t('Ganz nach hinten')]] as const).map(([dir, label]): MenuItem =>
        [label, dir === 'front' ? 'tofront' : dir === 'back' ? 'toback' : dir, () => ed.restack(dir), undefined, () => ed.canRestack(dir)]) },
      { sub: t('Beziehungen'), items: [
        ...REL_MODES.map((m): MenuItem => [REL_LABELS[m], `rel:${m}`, () => ed.startRelation(m), () => ed.tool === 'relate' && ed.relMode === m]),
      ] },
      'sep',
      [t('Verschachteln …'), 'nest', () => openNestDialog(ed)],
      'sep',
      [t('Nicht lasern'), '', () => ed.toggleNoLaser(), () => ed.sel.length > 0 && ed.sel.every((o) => o.noLaser), _, _, 'nolaser'],
    ]],
    [t('Seiten'), [
      [t('Neue Seite'), 'addpage', () => ed.addPage()],
      [t('Seite duplizieren'), '', () => ed.duplicatePage(), _, _, _, 'addpage'],
      [t('Seite löschen'), '', () => ed.deletePage(), _, _, _, 'addpage'],
      'sep',
      [t('Vorherige Seite'), 'prevpage', () => ed.setPage(ed.doc.page - 1)],
      [t('Nächste Seite'), 'nextpage', () => ed.setPage(ed.doc.page + 1)],
      'sep',
      { sub: t('Auswahl verschieben'), items: [
        [t('Auswahl auf vorherige Seite'), '', () => ed.moveToPage(ed.sel, ed.doc.page - 1), _, _, _, 'addpage'],
        [t('Auswahl auf nächste Seite'), '', () => ed.moveToPage(ed.sel, ed.doc.page + 1), _, _, _, 'addpage'],
      ] },
    ]],
    [t('Laser'), [
      [t('Konstruktion prüfen'), 'check', () => openCheck()],
      [t('Vorschau …'), 'preview', () => openPreview(ed)],
      [t('Laser-Ablauf …'), '', () => void import('../jobGraphDialog').then((m) => m.openJobGraphDialog(ed)), _, _, _, 'jobgraph'],
      [t('G-Code speichern …'), 'gcode', () => saveGCode(ed)],
      'sep',
      [t('Start'), 'start', () => startJob(ed)],
      [t('Rahmen'), 'frame', () => frameJob(ed, false)],
      [t('Kontur-Rahmen'), 'contour', () => frameJob(ed, true)],
      [t('Rahmen wiederholen'), 'framerepeat', toggleFrameRepeat, () => device.frameRepeat],
      'sep',
      [t('Laser einrichten …'), 'setup', () => openSetupWizard(ed)],
      { sub: t('Test und Kalibrieren'), items: [
        [t('Materialtest …'), 'materialtest', () => openMaterialTestDialog(ed)],
        [t('Materialtest auswerten …'), 'testphoto', () => openTestPhotoDialog(ed)],
        [t('Fokustest …'), 'focustest', () => openFocusTestDialog(ed)],
        [t('Passung kalibrieren …'), 'calibrate', () => openCalibrateDialog(ed)],
        [t('Achsen kalibrieren …'), 'axiscal', () => openAxisCalDialog(ed)],
      ] },
      { sub: t('Fernsteuerung'), items: [
        [t('Host-Modus …'), '', () => openRemoteHostDialog(ed), _, _, _, 'remote'],
        [t('Fernaufträge …'), '', () => openRemoteJobsDialog(ed), _, _, _, 'remote'],
        'sep',
        [t('Vom Host übernehmen …'), '', () => void openHostSyncDialog(ed), _, _, _, 'remote'],
      ] },
      { sub: t('Gerät'), items: [
        [t('Geräte …'), 'devices', () => openDevicesDialog(ed)],
        [t('Geräteeinstellungen …'), 'devsettings', () => openDeviceDialog(ed)],
        [t('Drehachse (Rotary) …'), 'rotary', () => openRotaryDialog()],
      ] },
      { sub: 'FluidNC', items: [
        [t('Konfiguration …'), '', () => import('../fluidncDialog').then((m) => m.openFluidConfig()), _, _, _, 'fluidnc'],
        [t('Dateien auf der Steuerung …'), '', () => import('../fluidncDialog').then((m) => m.openFluidFiles(ed)), _, _, _, 'fluidnc'],
      ] },
    ]],
    [t('Ansicht'), [
      [t('Alle Kameraüberlagerungen anzeigen'), 'camera-overlays', () => toggleCameraOverlays(ed), cameraOverlaysVisible],
      [t('Ganze Seite'), 'zoompage', () => ed.zoomPage()],
      [t('Auf Auswahl zoomen'), 'zoomsel', () => ed.zoomSelection()],
      [t('Vergrößern'), 'zoomin', () => ed.zoomAt(1.25)],
      [t('Verkleinern'), 'zoomout', () => ed.zoomAt(0.8)],
      'sep',
      [t('Drahtgitter / Gefüllt'), 'wire', () => ed.setFilled(!ed.filled)],
      { sub: t('Mittelpunkte zeigen'), items: [
        [t('Aus|Mittelpunkte'), '', () => ed.setSnap({ centers: 'off' }), () => ed.centerMarks === 'off', _, _, 'centermarks'],
        [t('Bei Auswahl und unter dem Mauszeiger'), '', () => ed.setSnap({ centers: 'auto' }), () => ed.centerMarks === 'auto', _, _, 'centermarks'],
        [t('Immer|Mittelpunkte'), '', () => ed.setSnap({ centers: 'all' }), () => ed.centerMarks === 'all', _, _, 'centermarks'],
      ] },
      'sep',
      [t('Gruppierte Tabs'), '', () => { saveGroupedTabs(!loadGroupedTabs()); ed.onTabsChange?.(); }, () => loadGroupedTabs(), _, _, 'tabsopts'],
      [t('Seiten in Tabs'), '', () => { saveTabPages(!loadTabPages()); ed.onTabsChange?.(); }, () => loadTabPages(), _, _, 'tabsopts'],
      { sub: t('Gitter'), items: [
        [t('Gitter anzeigen'), 'grid', () => ed.setGrid({ show: !ed.grid.show }), () => ed.grid.show],
        [t('Gitter einstellen …'), 'gridsettings', () => openGridDialog(ed)],
      ] },
      { sub: t('Hilfslinien'), items: [
        [t('Hilfslinien anzeigen'), '', () => ed.setGuideLayer({ hidden: ed.guidesShown() }), () => ed.guidesShown(), _, _, 'guides'],
        [t('Hilfslinien sperren'), '', () => ed.setGuideLayer({ locked: !ed.guidesLocked() }), () => ed.guidesLocked(), _, _, 'guides'],
        [t('Alle Hilfslinien löschen'), '', () => ed.clearGuides(), _, _, _, 'guides'],
      ] },
      'sep',
      { sub: t('Design'), items: [
        [t('Wie System|Design'), '', () => applyTheme(ed, 'system'), () => themeMode === 'system'],
        [t('Hell|Design'), '', () => applyTheme(ed, 'light'), () => themeMode === 'light'],
        [t('Dunkel|Design'), '', () => applyTheme(ed, 'dark'), () => themeMode === 'dark'],
      ] },
      { sub: t('Sprache'), items: [
        [t('Wie System|Sprache'), '', () => changeLanguage(ed, 'system'), () => langPref() === 'system'],
        ...LANGUAGES.map(([code, name]): MenuItem => [name, '', () => changeLanguage(ed, code), () => langPref() === code]),
      ] },
    ]],
    [t('Fenster'), [
      ...windowList().map(({ id, title }): MenuItem => [title, '', () => toggleWindow(id), () => !isHidden(id)]),
      'sep',
      { sub: t('Funktionsleisten'), items: [
        ...(Object.entries(barNames()) as [BarKey, string][]).map(([k, name]): MenuItem => [name, '', () => toggleBar(k), () => !isBarHidden(k)]),
        'sep',
        [t('Funktionsleisten anpassen …'), '', () => openToolbarDialog()],
      ] },
      'sep',
      { sub: t('Arbeitsbereich'), items: [
        [t('Arbeitsbereich wechseln …'), 'workspaces', () => openWorkspaceDialog()],
        [t('Als neuen Arbeitsbereich speichern …'), '', () => void saveWorkspaceAsAsk(), _, _, _, 'workspaces'],
        [t('Arbeitsbereich zurücksetzen'), '', () => void resetWorkspaceAsk(), _, _, _, 'workspaces'],
      ] },
      [t('Fenster und Leisten zurücksetzen'), '', () => (resetLayout(), showAllBars())],
    ]],
    [t('Hilfe'), [[t('Befehl suchen …'), 'cmdsearch', () => openCommandSearch()], [t('Lernpfad „Erste Gravur“'), 'learnpath', () => showLearnPath()], [t('Tastenkürzel'), 'help', () => showHelp()], 'sep', [t('Nach Updates suchen …'), '', () => openUpdateDialog()], [t('Über KizamuBeam …'), '', () => showAbout()]]],
  ];
  const bar = $('#menubar');
  const brand = h('img', { class: 'menubar-brand', alt: 'KizamuBeam', title: 'KizamuBeam', onclick: () => showAbout() }) as HTMLImageElement;
  const brandSrc = () => (brand.src = isDark() ? symbolDark : symbolLight);
  brandSrc();
  themeListeners.add(brandSrc);
  bar.append(brand);
  let openMenu: HTMLElement | null = null;
  const close = () => {
    openMenu?.classList.remove('open');
    openMenu = null;
  };
  // Einträge (auch Untermenüs, die beim Überfahren aufklappen) in eine Liste füllen;
  // Häkchen und Verfügbarkeit werden beim Öffnen des Hauptmenüs aktualisiert
  const fill = (list: HTMLElement, items: MenuItem[], checks: (() => void)[], path: string[]) => {
    let hasChecks = false;
    for (const it of items) {
      if (it === 'sep') list.append(h('hr'));
      else if (!Array.isArray(it)) {
        const subList = h('div', { class: 'menu-items' });
        fill(subList, it.items, checks, [...path, it.sub]);
        const sub = h('div', { class: 'submenu' }, h('button', { class: 'submenu-head' }, h('span', {}, it.sub), h('span', { class: 'submenu-arrow' }, '▸')), subList);
        // Untermenü links aufklappen, wenn rechts kein Platz ist
        sub.addEventListener('mouseenter', () => {
          sub.classList.remove('flip');
          if (sub.getBoundingClientRect().right + subList.offsetWidth > window.innerWidth) sub.classList.add('flip');
        });
        list.append(sub);
      } else {
        const enabled = it[4];
        if (it[1]) menuCommands.add(it[1]);
        const kbd = h('kbd');
        const showKey = () => { kbd.textContent = commandKey(it[1]); kbd.hidden = !kbd.textContent; };
        showKey();
        checks.push(showKey);
        const b = h('button', { onclick: () => { if (!enabled || enabled()) { close(); it[2](); } } }, h('span', {}, it[0]), kbd);
        if (enabled) checks.push(() => { b.disabled = !enabled(); });
        const visible = it[5];
        // Workspace: functions it does not show are hidden (the command search still finds them)
        const key = it[6] ?? it[1];
        if (visible || key) checks.push(() => { b.hidden = (!!visible && !visible()) || (!!key && !isVisible(key)); });
        registerCommand({ key: key || undefined, command: it[1] || undefined, label: it[0], path, run: it[2], enabled, available: visible });
        const checked = it[3];
        if (checked) {
          const mark = h('span', { class: 'check-mark' });
          b.prepend(mark);
          checks.push(() => (mark.textContent = checked() ? '✓' : ''));
          hasChecks = true;
        }
        list.append(b);
      }
    }
    list.classList.toggle('with-checks', hasChecks);
  };
  // After the workspace filter: no empty submenus, no separators at the edges or next to each other
  const tidy = (list: HTMLElement): boolean => {
    let any = false;
    let lastSep: HTMLElement | null = null;
    let lastWasItem = false;
    for (const el of [...list.children] as HTMLElement[]) {
      if (el.tagName === 'HR') {
        el.hidden = !lastWasItem;
        if (!el.hidden) lastSep = el;
        lastWasItem = false;
        continue;
      }
      if (el.classList.contains('submenu')) el.hidden = !tidy(el.querySelector<HTMLElement>(':scope > .menu-items')!);
      if (!el.hidden) {
        any = true;
        lastWasItem = true;
        lastSep = null;
      }
    }
    if (lastSep) lastSep.hidden = true;
    return any;
  };
  for (const [title, items] of menus) {
    const box = h('div', { class: 'menu' });
    const btn = h('button', {}, title);
    const list = h('div', { class: 'menu-items' });
    const checks: (() => void)[] = [];
    fill(list, items, checks, [title]);
    const open = () => {
      checks.forEach((f) => f());
      tidy(list);
      box.classList.add('open');
      openMenu = box;
    };
    btn.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      if (openMenu === box) return close();
      close();
      open();
    });
    btn.addEventListener('mouseenter', () => {
      if (openMenu && openMenu !== box) {
        close();
        open();
      }
    });
    box.append(btn, list);
    bar.append(box);
  }
  document.addEventListener('mousedown', (e) => {
    if (openMenu && !openMenu.contains(e.target as Node)) close();
  });
}

/** Logo, Version, Herkunft des Namens und Lizenz */
