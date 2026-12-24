// buildUI: assembles the main window.
import { $, h } from '../dom';
import { Editor } from '../editor';
import { PATTERN_GEN_ID } from '../pattern';
import { askGenConvert, openGenDialog } from '../generators/dialog';
import { bindEditorToolbarDialogs, createEditorToolbarControls } from '../toolbars/controls';
import { buildAppsPanel } from '../appsPanel';
import { buildCheckPanel } from '../checkPanel';
import { buildFxPanel } from '../fxPanel';
import { buildHistoryPanel } from '../historyPanel';
import { buildLaser, openPreview } from '../laser';
import { buildLibraryPanel, openAddSelectionDialog } from '../libraryPanel';
import { buildNotesPanel } from '../notesPanel';
import { buildObjectsPanel } from '../objectsPanel';
import { buildParamsPanel } from '../paramsPanel';
import { buildTabBar } from '../tabsBar';
import { buildView3dPanel } from '../view3d/panel';
import { dockWindow, initDock, setDockWorkspaceHidden, showWindow } from '../dock';
import { importFile, installDropAndPaste, saveProcessedBitmap } from '../files';
import { initSync } from '../syncDialog';
import { installEditorContext } from '../editorContext';
import { installSketchPanel } from '../sketchPanel';
import { isContourOffsetGenerator } from '../contourOffset';
import { isSketchObj } from '../editor/sketch';
import { isSlotGenerator } from '../slotPlacement';
import { machine } from '../machine';
import { maybeCheckForUpdates } from '../updateDialog';
import { maybeOfferSetup } from '../setupWizard';
import { mountFilletPanel } from '../filletPanel';
import { onImageResourceReady } from '../plugins/imageResource';
import { onMeshReady } from '../model3d/store';
import { openBackgroundDialog } from '../bgDialog';
import { openContourOffsetDialog } from '../contourOffsetDialog';
import { openGridArrayDialog } from '../arrayDialogs';
import { openJointDialog } from '../jointDialog';
import { openPatternDialog } from '../patternDialog';
import { openShapeBuilderDialog } from '../shapeBuilderDialog';
import { openSlotPlacementDialog } from '../slotPlacementDialog';
import { openVectorFitDialog } from '../vectorDialog';
import { refreshBars, setToolbarControls } from '../toolbars';
import { registerCoreSettings } from '../settings/core';
import { startAgentBridge } from '../agent';
import { startRemoteHost } from '../remoteHost';
import { t } from '../i18n';
import { initWorkspaces } from '../workspaces';
import { maybeAskWorkspace, mountWorkspaceSwitcher, registerWorkspaceSettings } from '../workspaces/ui';
import { mountLearnPath } from '../learnPath';
import { buildBars } from './bars';
import { beginShapeBuilder, changeLanguage, shortcutCommands, translateStatic } from './commands';
import { fixedKeyRows } from './help';
import { openAdjustDialog, openTraceDialog } from './imageDialogs';
import { buildLayers } from './layers';
import { buildMenu, saveOnClose } from './menu';
import { buildPalette, buildStatus } from './palette';
import { askDistance, openCornerDialog } from './pathDialogs';
import { buildTextEditor } from './textEditor';
import { applyTheme, editBarcode, initTheme, themeMode } from './theme';

export function buildUI(ed: Editor) {
  // Workspace filter first: the bars, menus and toolbox are built with it
  initWorkspaces();
  translateStatic();
  initTheme(ed);
  dockWindow('cuts', t('Schnitte / Layer'), { bodyId: 'layers' });
  dockWindow('objects', t('Objekte'), { bodyId: 'objects' });
  bindEditorToolbarDialogs(ed, {
    corner: () => openCornerDialog(ed), adjust: () => openAdjustDialog(ed), trace: () => openTraceDialog(ed),
  });
  const controls = createEditorToolbarControls(ed, refreshBars);
  const sketch = installSketchPanel(ed);
  setToolbarControls({
    definitions: { bars: [...controls.definitions.bars, ...sketch.definitions.bars], groups: [...controls.definitions.groups, ...sketch.definitions.groups] },
    controls: [...controls.controls, ...sketch.controls], actions: sketch.actions, contextual: sketch.contextual, visibleInWorkspace: sketch.visibleInWorkspace,
    dispose() { controls.dispose(); sketch.dispose(); },
  });
  buildBars(ed);
  buildLayers(ed);
  const contextCallbacks = {
    adjust: () => openAdjustDialog(ed), trace: () => openTraceDialog(ed), background: () => openBackgroundDialog(ed),
    saveBitmap: () => saveProcessedBitmap(ed), vectorFit: () => openVectorFitDialog(ed), builder: () => beginShapeBuilder(ed), builderGuided: () => openShapeBuilderDialog(ed),
    library: () => openAddSelectionDialog(ed), preview: () => openPreview(ed), objects: () => showWindow('objects'),
  };
  buildObjectsPanel(ed, contextCallbacks);
  buildHistoryPanel(ed);
  buildLibraryPanel(ed);
  buildParamsPanel(ed);
  buildNotesPanel(ed);
  buildFxPanel(ed);
  void saveOnClose(ed);
  buildCheckPanel(ed);
  buildView3dPanel(ed);
  buildAppsPanel(ed);
  buildLaser(ed);
  // First start: ask for the workspace, then the laser setup assistant
  setTimeout(() => maybeAskWorkspace(ed, () => maybeOfferSetup(ed)), 300);
  setTimeout(() => maybeCheckForUpdates(), 5000);
  initSync(ed);
  initDock();
  // Don't obscure stop controls while a machine job or test fire still needs attention.
  const refreshDockWorkspace = () => setDockWorkspaceHidden(!!ed.sketchEdit && !machine.running && !machine.fire.locked);
  ed.on(refreshDockWorkspace);
  machine.on((event) => { if (event.type !== 'line') refreshDockWorkspace(); });
  refreshDockWorkspace();
  registerCoreSettings(ed, {
    theme: () => themeMode,
    setTheme: (m) => applyTheme(ed, m),
    setLanguage: (p) => changeLanguage(ed, p),
    shortcutCommands: () => shortcutCommands,
    fixedKeys: fixedKeyRows,
  });
  buildMenu(ed);
  mountWorkspaceSwitcher();
  registerWorkspaceSettings();

  const isolationBadge = h('div', { class: 'editor-isolation-badge', hidden: true },
    h('span', {}, t('Isolation aktiv – kein Ausgabefilter')),
    h('button', { type: 'button', class: 'btn', onclick: () => ed.leaveIsolation() }, t('Isolation verlassen')));
  document.body.append(isolationBadge);
  ed.on(() => { isolationBadge.hidden = !ed.isolation; });
  installEditorContext(ed, contextCallbacks);
  buildPalette(ed);
  mountFilletPanel(ed);
  buildStatus(ed);
  startAgentBridge(ed);
  void startRemoteHost(ed);
  buildTextEditor(ed);
  ed.onImport = () => importFile(ed);
  // 3D-Modelle aus der automatischen Sicherung kommen etwas später: 3D-Ansicht und Prüfung neu zeichnen
  onMeshReady(() => ed.emit('doc'));
  onImageResourceReady(() => ed.emit('doc'));
  ed.onGridArray = () => openGridArrayDialog(ed);
  ed.onBarcodeEdit = (o) => editBarcode(ed, o);
  ed.onGenEdit = (o) => (o.shape.kind === 'gen' && o.shape.gen === PATTERN_GEN_ID ? openPatternDialog(ed, { edit: o }) : o.shape.kind === 'gen' && isContourOffsetGenerator(o.shape.gen) ? openContourOffsetDialog(ed) : o.shape.kind === 'gen' && isSlotGenerator(o.shape.gen) ? openSlotPlacementDialog(ed, o) : isSketchObj(o) ? void ed.editSketch(o) : openGenDialog(ed, '', o));
  ed.onGenGuard = askGenConvert;
  ed.onJointDialog = () => openJointDialog(ed);
  ed.onRelDistance = (cur) => askDistance(cur);
  installDropAndPaste(ed, $('#stage'));
  buildTabBar(ed);
  mountLearnPath(ed);
}
