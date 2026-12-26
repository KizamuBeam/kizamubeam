// Laser window: status, cut order, optimize dialog and the Laser tab.
import { DEFAULT_DEVICE, Device, DirOrder, StartFrom, formatDuration, fwLabel, isManualOrder, moveLines, rotaryOn, toMachine } from '../gcode';
import { type Editor } from '../editor';
import { OVERRIDE, RAPID_OVERRIDE, TOGGLE_FLOOD, TOGGLE_MIST, digitalOutputs, outputCmd, pinNames } from '../fluidnc';
import { PortInfo, UsbDeviceInfo, isTauri, machine, usbLabel } from '../machine';
import { cameraTab } from '../cameraui';
import { confirmAsync } from '../confirmDialog';
import { dec, t, tBackend, tn } from '../i18n';
import { dockWindow, isShown, windowBody } from '../dock';
import { getPluginDriver } from '../plugins/registry';
import { h, setIcon } from '../dom';
import { installFireOverlay } from '../fireUi';
import { materialTab } from '../materialui';
import { onImageReady } from '../images';
import { onShortcutsChanged, withShortcut } from '../commandKeys';
import { scheduleStartPoints, setStartPointJobFactory } from '../startPoints';
import { consoleTab } from './console';
import { openDeviceDialog } from './deviceDialog';
import { openDevicesDialog } from './devicesDialog';
import { frameJob, frameLoopListeners, frameLooping, makeJob, saveGCode, startJob, uploadListeners, uploadRuidaToController, uploading } from './job';
import { buildFrameViewRow, moveTab } from './move';
import { openPreview } from './preview';
import { openRotaryDialog } from './rotaryDialog';
import { applyBed, device, deviceChanged, deviceEditBlocked, deviceListeners, effOrder, fw, jobOrder, notify, onDeviceChange, resetJobOrder, selectDevice, sendAll, setNotify, store } from './state';

// ---------- Laser-Panel ----------

export function buildLaser(ed: Editor) {
  installFireOverlay();
  applyBed(ed);
  // Die Lage auf dem Bett zählt nur, wenn absolut gelasert wird und keine Drehachse läuft
  ed.checkBedApplies = () => device.startFrom === 'absolute' && !rotaryOn(device);
  // Manuell ist die Reihenfolge nur, wenn kein Optimierer umsortiert (#153: dann warnt die Prüfung vor innen-vor-außen)
  ed.manualOrder = () => isManualOrder(effOrder());
  // Jeder Bereich ist ein eigenes Fenster (andockbar, als Reiter stapelbar, siehe dock.ts)
  const wins: [string, string, HTMLElement, (() => void)?][] = [
    ['laser', t('Laser'), laserTab(ed)],
    ['move', t('Verschieben'), moveTab(ed)],
    ['console', t('Konsole'), consoleTab(ed), () => windowBody('console').querySelector('input')?.focus()],
    ['material', t('Material'), materialTab(ed)],
    ['camera', t('Kamera'), cameraTab(ed)],
  ];
  for (const [id, title, el, onShow] of wins) dockWindow(id, title, { onShow }).append(el);
  // Laserkopf auf der Arbeitsfläche
  machine.on((e) => {
    if (e.type !== 'status' && e.type !== 'connection') return;
    const p = machine.connected ? machine.status.wpos : null;
    const old = ed.laserPos;
    if (!p) {
      if (old) {
        ed.laserPos = null;
        ed.redraw();
        // Verlorene Position ist planungsrelevant wie eine geänderte (nur bei Start ab aktueller Position)
        if (device.startFrom === 'current') scheduleStartPoints(ed);
      }
    } else if (!old || Math.abs(old.x - p[0]) > 1e-3 || Math.abs(old.y - p[1]) > 1e-3) {
      ed.laserPos = { x: p[0], y: p[1] };
      ed.redraw();
      // Die Kopfposition beeinflusst den Plan nur, wenn von der aktuellen Position gestartet wird
      if (device.startFrom === 'current') scheduleStartPoints(ed);
    }
  });
  // Geplante Laserstartpunkte (Overlay in der Arbeitsfläche): bei planungsrelevanten Änderungen
  // neu berechnen; reine View-Änderungen (Zoom/Pan/Theme) zeichnen nur über das vorhandene dirty-Flag neu.
  ed.on((what) => {
    if (what === 'doc') scheduleStartPoints(ed);
    else if (what === 'sel' && device.cutSelected) scheduleStartPoints(ed);
  });
  onDeviceChange(() => scheduleStartPoints(ed));
  // Planungsablauf für das Overlay registrieren (startPoints.ts importiert laser.ts bewusst nicht).
  setStartPointJobFactory((target) => makeJob(target, true, undefined, true));
  // Nachgeladenes Raster (z. B. bearbeitetes Bild aus einer geöffneten Datei): nur neu planen, wenn das
  // Overlay an ist und gerade nichts angezeigt wird — also ein früherer Lauf an fehlenden
  // Bilddaten gescheitert ist. Reines Nachzeichnen übernimmt weiterhin der Redraw.
  onImageReady(() => {
    if (ed.showStartPoints && !ed.startPointsCache) scheduleStartPoints(ed);
  });
  if (ed.showStartPoints) scheduleStartPoints(ed);
}

function stateText(): [string, string] {
  if (machine.fire.locked) return [t('Testfeuer'), 'busy'];
  if (machine.connecting) return [t('Verbinde …'), 'busy'];
  if (!machine.connected) return [t('Nicht verbunden'), ''];
  const s = machine.status.state;
  const names: Record<string, string> = {
    Idle: t('Bereit'), Run: t('Läuft'), Hold: t('Angehalten'), Jog: t('Fährt'), Alarm: t('Alarm'), Door: t('Tür offen'), Home: t('Referenzfahrt'), Check: t('Prüfmodus'), Sleep: t('Ruhezustand'),
  };
  const label = names[s] ?? (s || t('Verbunden'));
  return [label, s === 'Alarm' || s === 'Door' ? 'error' : s === 'Idle' || !s ? 'ok' : 'busy'];
}


/**
 * Schnittreihenfolge für diesen Job (V3, #153; V4: plus Ecke-Start): vier Override-Checkboxen mit den gleichen Texten wie das
 * Geräte-Preset; ein gesetzter Haken gilt nur für die nächsten Jobs (sitzungsweit, nicht gespeichert),
 * ein Wert gleich dem Preset folgt wieder dem Preset. Zurücksetzen verwirft alle Overrides.
 */
function jobOrderBox(ed: Editor, check: (label: string, title: string, get: () => boolean, set: (v: boolean) => void) => HTMLElement): HTMLElement {
  const preset = { innerFirst: () => device.optInnerFirst, travel: () => device.optTravel, group: () => device.optGroup, cornerStart: () => device.optCornerStart };
  const box = (key: keyof typeof preset, label: string, title: string) =>
    check(label, title, () => jobOrder[key] ?? preset[key](), (v) => {
      jobOrder[key] = v === preset[key]() ? null : v;
      if (isShown('check')) ed.runCheck();
    });
  const reset = h('button', { class: 'btn small', onclick: () => { resetJobOrder(); if (isShown('check')) ed.runCheck(); } }, t('Zurück zum Preset')) as HTMLButtonElement;
  const refresh = () => {
    reset.hidden = jobOrder.innerFirst === null && jobOrder.travel === null && jobOrder.group === null && jobOrder.cornerStart === null;
  };
  deviceListeners.add(refresh);
  refresh();
  return h('details', { class: 'job-order' },
    h('summary', { title: t('Abweichend vom Geräte-Preset nur für die nächsten Jobs (wird nicht gespeichert).') }, t('Schnittreihenfolge für diesen Job')),
    box('innerFirst', t('Innere Formen zuerst'), t('Löcher und Innenkonturen vor ihrer Außenkontur schneiden')),
    box('travel', t('Leerwege verkürzen'), t('Nächstgelegene Form als nächste schneiden (Alternative zur manuellen Reihenfolge)')),
    box('group', t('Gruppen zusammenhalten'), t('Formen eines Objekts bzw. einer Gruppe bevorzugt nacheinander schneiden')),
    box('cornerStart', t('In Ecken beginnen'), t('Geschlossene Konturen an der schärfsten Ecke beginnen (Einstich unauffällig)')),
    reset,
  );
}


/**
 * Optimierung der Schnittreihenfolge als eigener Dialog (Geräte-Preset, wie bei anderen Lösungen am Markt üblich): acht Umsortier-Schalter in drei Gruppen als Entwurf,
 * der erst bei Übernehmen ins Geräte-Preset geschrieben wird (Abbrechen verwirft). Job-Overrides
 * („Schnittreihenfolge für diesen Job") und CutOrder-Import wirken auf die vier ursprünglichen
 * Schalter und gehen dort vor; für die vier neuen Schalter (Richtung, Start, Vorgaben) gilt
 * stets das Geräte-Preset.
 * „Persönliche Vorgaben" speichert/lädt den Entwurf als JSON unter 'kizamu.optDefaults'
 * (localStorage, nur dieses Gerät-Rechners) und schreibt nie direkt ins Gerät.
 */
export function openOptimizeDialog() {
  if (deviceEditBlocked()) return;
  // Acht Opt-Felder direkt aus dem Geräte-Modell (Engine führt sie seit Schritt 3).
  type OptDraft = Pick<Device,
    'optInnerFirst' | 'optTravel' | 'optGroup' | 'optCornerStart' |
    'optDirOrder' | 'optBestStart' | 'optBestDirection' | 'optLessTurns'>;
  type BoolKey = 'optInnerFirst' | 'optTravel' | 'optGroup' | 'optCornerStart' | 'optBestStart' | 'optBestDirection' | 'optLessTurns';
  const OPT_STORE = 'kizamu.optDefaults';
  const DIRS: DirOrder[] = ['none', 'ltr', 'rtl', 'ttb', 'btt'];
  // Werksvorgabe aus dem Geräte-Modell
  const factoryBase: OptDraft = {
    optInnerFirst: DEFAULT_DEVICE.optInnerFirst,
    optTravel: DEFAULT_DEVICE.optTravel,
    optGroup: DEFAULT_DEVICE.optGroup,
    optCornerStart: DEFAULT_DEVICE.optCornerStart,
    optDirOrder: DEFAULT_DEVICE.optDirOrder,
    optBestStart: DEFAULT_DEVICE.optBestStart,
    optBestDirection: DEFAULT_DEVICE.optBestDirection,
    optLessTurns: DEFAULT_DEVICE.optLessTurns,
  };
  // Persönliche Vorgabe: nur bekannte Felder mit passendem Typ übernehmen
  const loadStored = (): Partial<OptDraft> | null => {
    try {
      const raw = localStorage.getItem(OPT_STORE);
      if (!raw) return null;
      const p = JSON.parse(raw) as Partial<OptDraft>;
      if (!p || typeof p !== 'object') return null;
      const out: Partial<OptDraft> = {};
      (['optInnerFirst', 'optTravel', 'optGroup', 'optCornerStart', 'optBestStart', 'optBestDirection', 'optLessTurns'] as BoolKey[])
        .forEach((k) => { if (typeof p[k] === 'boolean') out[k] = p[k]; });
      if (DIRS.includes(p.optDirOrder as DirOrder)) out.optDirOrder = p.optDirOrder;
      return out;
    } catch {
      return null;
    }
  };
  const d: OptDraft = {
    optInnerFirst: device.optInnerFirst,
    optTravel: device.optTravel,
    optGroup: device.optGroup,
    optCornerStart: device.optCornerStart,
    optDirOrder: device.optDirOrder,
    optBestStart: device.optBestStart,
    optBestDirection: device.optBestDirection,
    optLessTurns: device.optLessTurns,
    ...loadStored(),
  };
  const inputs = new Map<BoolKey, HTMLInputElement>();
  const box = (key: BoolKey, label: string, title: string) => {
    const c = h('input', { type: 'checkbox', onchange: (e: Event) => (d[key] = (e.target as HTMLInputElement).checked) }) as HTMLInputElement;
    c.checked = d[key];
    inputs.set(key, c);
    return h('label', { class: 'check', title }, c, label);
  };
  const dirSel = h('select', { onchange: (e: Event) => (d.optDirOrder = (e.target as HTMLSelectElement).value as DirOrder) }) as HTMLSelectElement;
  ([
    ['none', t('Aus')],
    ['ltr', t('Links nach rechts')],
    ['rtl', t('Rechts nach links')],
    ['ttb', t('Oben nach unten')],
    ['btt', t('Unten nach oben')],
  ] as [DirOrder, string][]).forEach(([v, label]) => dirSel.append(h('option', { value: v }, label)));
  dirSel.value = d.optDirOrder;
  const sync = () => {
    inputs.forEach((c, k) => (c.checked = d[k]));
    dirSel.value = d.optDirOrder;
  };
  const group = (legend: string, ...body: HTMLElement[]) =>
    h('fieldset', {}, h('legend', {}, legend), h('div', { class: 'form' }, ...body));
  const dlg = h('dialog', { class: 'device-dialog' },
    h('h3', {}, t('Optimierung der Schnittreihenfolge')),
    group(t('Reihenfolge'),
      box('optInnerFirst', t('Innere Formen zuerst'), t('Löcher und Innenkonturen vor ihrer Außenkontur schneiden')),
      box('optTravel', t('Leerwege verkürzen'), t('Nächstgelegene Form als nächste schneiden (Alternative zur manuellen Reihenfolge)')),
      box('optGroup', t('Gruppen zusammenhalten'), t('Formen eines Objekts bzw. einer Gruppe bevorzugt nacheinander schneiden')),
      h('label', {}, t('Richtungsreihenfolge')), dirSel,
      box('optLessTurns', t('Richtungswechsel reduzieren'), t('Bevorzugt Bahnen in aktueller Fahrtrichtung (kein Backlash-Ausgleich)')),
    ),
    group(t('Startpunkt & Richtung'),
      box('optCornerStart', t('In Ecken beginnen'), t('Geschlossene Konturen an der schärfsten Ecke beginnen (Einstich unauffällig)')),
      box('optBestStart', t('Besten Startpunkt wählen'), t('Geschlossene Konturen: Start am nächsten Eckpunkt, ohne Umsortierung')),
      box('optBestDirection', t('Beste Richtung wählen'), t('Offene Konturen ab dem näheren Ende; geschlossene werden nie umgedreht')),
    ),
    group(t('Persönliche Vorgaben'),
      h('button', {
        class: 'btn', title: t('Entwurf auf die persönliche Vorgabe zurücksetzen (sonst Werksvorgabe)'),
        onclick: () => {
          Object.assign(d, loadStored() ?? factoryBase);
          sync();
        },
      }, t('Auf Standard zurücksetzen')),
      h('button', {
        class: 'btn', title: t('Aktuellen Entwurf als persönliche Vorgabe speichern'),
        onclick: () => {
          try {
            localStorage.setItem(OPT_STORE, JSON.stringify(d));
          } catch {
            notify(t('Einstellung konnte nicht gespeichert werden.'), true);
          }
        },
      }, t('Als Vorgabe speichern')),
    ),
    h('div', { class: 'note' }, t('Geräte-Preset: gilt für alle Jobs dieses Geräts. Abweichungen nur für diesen Job unter „Schnittreihenfolge für diesen Job“.')),
    h('div', { class: 'dialog-buttons' },
      h('button', { class: 'btn', onclick: () => done() }, t('Abbrechen')),
      h('button', {
        class: 'btn primary',
        onclick: () => {
          (document.activeElement as HTMLElement | null)?.blur();
          Object.assign(device, d);
          deviceChanged();
          done();
        },
      }, t('Übernehmen')),
    ),
  );
  // Explizit entfernen: Der close-Listener räumt Esc ab, die Buttons räumen selbst ab
  // (nicht jede Umgebung stellt das close-Event zuverlässig zu).
  const done = () => { dlg.close(); dlg.remove(); };
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('keydown', (e) => e.stopPropagation());
  document.body.append(dlg);
  dlg.showModal();
}

function laserTab(ed: Editor): HTMLElement {
  const root = h('div', { class: 'laser-tab' });
  const big = (icon: string, label: string, title: string, onclick: () => void) =>
    h('button', { class: 'btn', title, onclick }, h('span', { icon }), label);
  const dot = h('span', { class: 'dot' });
  const stTxt = h('span', {});
  const posTxt = h('span', { class: 'pos' });
  const portSel = h('select', { class: 'port', title: t('Schnittstelle oder Netzwerk') }) as HTMLSelectElement;
  const refreshBtn = h('button', { class: 'ib small', title: t('Schnittstellen neu suchen'), icon: 'refresh', onclick: () => loadPorts() });
  const connBtn = h('button', { class: 'btn' }, t('Verbinden')) as HTMLButtonElement;
  connBtn.addEventListener('click', async () => {
    if (machine.connected) return machine.disconnect();
    applyPortChoice();
    await machine.connect(device);
  });
  const startB = big('play', t('Start'), t('Job starten'), () => startJob(ed));
  const pauseB = big('pause', t('Pause'), t('Anhalten / fortsetzen'), () => (machine.status.state.startsWith('Hold') ? machine.resume() : machine.pause()));
  const stopB = big('stop', t('Stopp'), t('Job abbrechen'), () => machine.stop());
  const frameB = big('frame', t('Rahmen'), t('Rechteck um den Job abfahren'), () => frameJob(ed, false));
  const contourB = big('contour', t('Kontur'), t('Umriss des Jobs abfahren (Gummiband)'), () => frameJob(ed, true));
  const homeB = big('home', t('Home'), t('Referenzfahrt'), async () => {
    if (device.limitSwitches === 'no' && !await confirmAsync(t('Für dieses Gerät ist angegeben, dass es keine Endschalter hat. Eine Referenzfahrt fährt dann bis zum Anschlag.\n\nTrotzdem referenzieren?'), { focus: 'cancel' })) return;
    if (rotaryOn(device) && device.rotary.axis === 'Y' && !await confirmAsync(t('Die Drehachse steckt am Y-Anschluss. Eine Referenzfahrt kann sie endlos drehen lassen, weil es dort keinen Endschalter gibt.\n\nTrotzdem referenzieren?'), { focus: 'cancel' })) return;
    machine.send((machine.remote ? machine.fw : fw()).home);
  });
  const originB = big('origin', t('Ursprung'), t('Zum Nullpunkt fahren'), () => sendAll(moveLines(device, 'X0 Y0')));
  const previewTitle = () => withShortcut(t('Vorschau mit Zeitschätzung'), 'preview');
  const previewB = big('preview', t('Vorschau'), previewTitle(), () => openPreview(ed));
  onShortcutsChanged(() => (previewB.title = previewTitle()));
  const saveB = big('gcode', 'G-Code', t('G-Code speichern'), () => saveGCode(ed));
  const ruidaMemB = h('button', {
    class: 'btn',
    title: t('Job als benannte Datei im internen Speicher der Ruida-Steuerung ablegen (ohne sofortigen Start)'),
    onclick: () => uploadRuidaToController(ed),
  }, t('In Steuerung speichern …')) as HTMLButtonElement;
  const bar = h('div', { class: 'progress' }, h('div', { class: 'fill' }));
  const progTxt = h('div', { class: 'progress-text' });
  const msg = h('div', { class: 'note laser-msg' });
  const startFrom = h('select', { onchange: (e: Event) => ((device.startFrom = (e.target as HTMLSelectElement).value as StartFrom), deviceChanged()) },
    h('option', { value: 'absolute' }, t('Absolute Koordinaten')),
    h('option', { value: 'user' }, t('Benutzer-Ursprung')),
    h('option', { value: 'current' }, t('Aktuelle Position')),
  ) as HTMLSelectElement;
  const originGrid = h('div', { class: 'origin-grid', title: t('Job-Ursprung: dieser Punkt des Jobs liegt am Startpunkt') });
  const originBtns = Array.from({ length: 9 }, (_, k) => {
    const b = h('button', { onclick: () => ((device.jobOrigin = k), deviceChanged()) });
    originGrid.append(b);
    return b;
  });
  const check = (label: string, title: string, get: () => boolean, set: (v: boolean) => void) => {
    const c = h('input', { type: 'checkbox', onchange: (e: Event) => (set((e.target as HTMLInputElement).checked), deviceChanged()) }) as HTMLInputElement;
    deviceListeners.add(() => (c.checked = get()));
    c.checked = get();
    return h('label', { class: 'check', title }, c, label);
  };
  // Während des Jobs nachsteuern: Overrides für Leistung, Vorschub und Eilgang, Air Assist, Ausgänge (GRBL-Familie)
  const ovVal: Record<'feed' | 'power', HTMLButtonElement> = {} as never;
  const ovRow = (kind: 'feed' | 'power', label: string, title: string) => {
    const c = OVERRIDE[kind];
    const b = (txt: string, code: number, tip: string) => h('button', { class: 'btn small', title: tip, onclick: () => machine.realtime(code) }, txt);
    ovVal[kind] = h('button', { class: 'btn small ov-val', title: t('Auf 100 % zurücksetzen'), onclick: () => machine.realtime(c.reset) }, '100 %') as HTMLButtonElement;
    return [h('label', { title }, label), h('div', { class: 'ov-row' }, b('−10', c.minus10, t('10 % weniger')), b('−1', c.minus1, t('1 % weniger')), ovVal[kind], b('+1', c.plus1, t('1 % mehr')), b('+10', c.plus10, t('10 % mehr')))];
  };
  const rapidBtns = ([25, 50, 100] as const).map((p) => h('button', { class: 'btn small', onclick: () => machine.realtime(RAPID_OVERRIDE[p]) }, `${p} %`) as HTMLButtonElement);
  const airBtn = h('button', {
    class: 'btn small',
    title: t('Air Assist sofort ein- oder ausschalten, auch während des Jobs'),
    onclick: () => machine.realtime(device.airCmd === 'M7' ? TOGGLE_MIST : TOGGLE_FLOOD),
  }, t('Air Assist')) as HTMLButtonElement;
  const { row: frameViewRow, pointerB: framePointerB, toolB: frameToolB } = buildFrameViewRow();
  const outRow = h('div', { class: 'ov-row' });
  // Zu, solange nichts läuft (spart Platz); beim Start eines Jobs geht es von selbst auf
  const ovBox = h('details', { class: 'ov-box' },
    h('summary', {}, t('Nachsteuern')),
    h('div', { class: 'form' },
      ...ovRow('power', t('Leistung'), t('Laserleistung des laufenden Jobs in Prozent der eingestellten Werte (10 … 200 %)')),
      ...ovRow('feed', t('Geschwindigkeit'), t('Vorschub des laufenden Jobs in Prozent der eingestellten Werte (10 … 200 %)')),
      h('label', { title: t('Eilgang (Leerfahrten) in Prozent') }, t('Eilgang')), h('div', { class: 'ov-row' }, ...rapidBtns),
      h('label', {}, t('Zubehör')), h('div', { class: 'ov-row' }, airBtn),
      h('label', { class: 'ov-out-label', title: t('Freie Ausgänge der FluidNC-Konfiguration (user_outputs), z. B. für Absaugung oder Licht') }, t('Ausgänge')), outRow,
    ),
  );
  const fillOutputs = () => {
    outRow.textContent = '';
    const outs = machine.fluid ? digitalOutputs(machine.fluid.values) : [];
    for (const o of outs)
      outRow.append(h('span', { class: 'ov-out', title: o.pin }, `P${o.n}`,
        h('button', { class: 'btn small', onclick: () => machine.send(outputCmd(o.n, true)) }, t('an')),
        h('button', { class: 'btn small', onclick: () => machine.send(outputCmd(o.n, false)) }, t('aus'))));
    outRow.hidden = !outs.length;
    (ovBox.querySelector('.ov-out-label') as HTMLElement).hidden = !outs.length;
  };
  fillOutputs();
  let ovOpened = false;
  const pinTxt = h('div', { class: 'note pins' });
  const devSel = h('select', { class: 'port', title: t('Gerät'), onchange: (e: Event) => selectDevice(ed, (e.target as HTMLSelectElement).value) }) as HTMLSelectElement;
  const fillDevices = () => {
    devSel.textContent = '';
    for (const d of store.devices) devSel.append(h('option', { value: d.id }, `${d.name} (${fwLabel(d.fw)})`));
    devSel.value = device.id;
  };
  root.append(
    h('div', { class: 'conn-row' }, devSel, h('button', { class: 'btn', title: t('Geräte hinzufügen, bearbeiten, löschen'), onclick: () => openDevicesDialog(ed) }, t('Geräte …'))),
    h('div', { class: 'laser-status' }, h('span', {}, dot, stTxt), posTxt),
    pinTxt,
    h('div', { class: 'conn-row' }, portSel, refreshBtn, connBtn),
    h('div', { class: 'laser-grid' }, startB, pauseB, stopB, frameB, contourB, homeB, originB, previewB, saveB),
    ruidaMemB,
    frameViewRow,
    bar,
    progTxt,
    ovBox,
    h('div', { class: 'form' },
      h('label', {}, t('Starten ab')), startFrom,
      h('label', {}, t('Job-Ursprung')), originGrid,
    ),
    h('div', { class: 'checks' },
      check(t('Nur Auswahl'), t('Nur die ausgewählten Objekte lasern'), () => device.cutSelected, (v) => (device.cutSelected = v)),
      check(t('Rahmen wiederholen'), t('Rahmen und Kontur laufen in einer Schleife, bis man sie erneut anklickt oder stoppt. Jede Runde wird neu berechnet, verschobene Objekte sind also gleich in der nächsten Runde zu sehen.'), () => device.frameRepeat, (v) => (device.frameRepeat = v)),
      check(t('Drehachse'), t('Rotary einschalten: Y wird zur Umfangsrichtung des Objekts'), () => device.rotary.enabled, (v) => (device.rotary = { ...device.rotary, enabled: v })),
      h('button', { class: 'btn small', title: t('Drehachse (Rotary) einrichten'), onclick: () => openRotaryDialog() }, t('Drehachse …')),
    ),
    jobOrderBox(ed, check),
    h('div', { class: 'conn-row' },
      h('button', { class: 'btn', title: t('Umsortier-Schalter des Geräte-Presets einstellen (Innen zuerst, Leerwege, Gruppen, Ecken)'), onclick: () => openOptimizeDialog() }, t('Optimierung …')),
      h('button', { class: 'btn', onclick: () => openDeviceDialog(ed) }, h('span', { icon: 'settings' }), t('Geräteeinstellungen')),
      h('button', { class: 'btn', title: t('Schritt für Schritt von der Verbindung bis zum ersten Testauftrag'), onclick: () => import('../setupWizard').then((m) => m.openSetupWizard(ed)) }, t('Laser einrichten …')),
    ),
    msg,
  );
  let msgTimer = 0;
  setNotify((m, error = false) => {
    machine.log(m, error ? 'error' : 'info');
    msg.textContent = m;
    msg.classList.toggle('error', error);
    clearTimeout(msgTimer);
    msgTimer = window.setTimeout(() => (msg.textContent = ''), 12000);
  });

  let ports: PortInfo[] = [];
  let usbList: UsbDeviceInfo[] = [];
  /** USB devices of a driver plugin: value USB + device id ('' = first matching device) */
  const USB = '__usb__:';
  const NET = '__net__';
  const NET_WS = '__ws__';
  const REMOTE = '__remote__';
  const fillPorts = () => {
    portSel.textContent = '';
    const usb = device.fw === 'plugin' ? getPluginDriver(device.driver)?.manifest.driver?.transport : undefined;
    // A driver that only speaks USB bulk has no use for serial ports
    const usbOnly = !!usb?.kinds.includes('usb') && !usb.kinds.includes('serial');
    const names = usbOnly ? [] : ports.map((p) => p.name);
    if (device.port && !names.includes(device.port) && !usbOnly) names.unshift(device.port);
    for (const n of names) {
      const p = ports.find((x) => x.name === n);
      portSel.append(h('option', { value: n }, p?.description ? `${n} (${p.description})` : n));
    }
    if (!names.length && !usbOnly) portSel.append(h('option', { value: '', disabled: true }, t('Keine serielle Schnittstelle gefunden')));
    if (usb?.kinds.includes('usb')) {
      const ids = usbList.map((u) => u.id);
      if (device.usbDevice && !ids.includes(device.usbDevice)) portSel.append(h('option', { value: USB + device.usbDevice }, t('USB: {device} (nicht angeschlossen)', { device: device.usbDevice })));
      for (const u of usbList) portSel.append(h('option', { value: USB + u.id }, t('USB: {device}', { device: usbLabel(u) })));
      if (!device.usbDevice) portSel.append(h('option', { value: USB }, usbList.length ? t('USB: erstes passendes Gerät') : t('USB: kein passendes Gerät gefunden')));
    }
    if (device.fw === 'ruida') {
      portSel.append(h('option', { value: NET }, t('Netzwerk (UDP): {address}', { address: `${device.host}:${device.ruidaPort || 50200}` })));
    } else if (device.fw === 'plugin') {
      if (!usb || usb.kinds.includes('tcp') || usb.kinds.includes('udp'))
        portSel.append(h('option', { value: NET }, t('Netzwerk: {address}', { address: `${device.host}:${device.tcpPort}` })));
    } else {
      portSel.append(h('option', { value: NET }, t('WLAN: {address}', { address: `${device.host}:${device.tcpPort}` })));
      portSel.append(h('option', { value: NET_WS }, t('WLAN (WebSocket): {address}', { address: `${device.host}:${device.wsPort}` })));
    }
    if (device.conn === 'remote' || device.remoteFp) portSel.append(h('option', { value: REMOTE }, t('Anderer KizamuBeam: {address}', { address: `${device.host}:${device.remotePort}` })));
    if ((device.conn === 'usb' || usbOnly) && usb?.kinds.includes('usb')) {
      portSel.value = USB + (device.usbDevice ?? '');
      return;
    }
    portSel.value = device.conn === 'tcp' || ((device.fw === 'ruida' || device.fw === 'plugin') && device.conn === 'ws') ? NET : device.conn === 'ws' ? NET_WS : device.conn === 'remote' ? REMOTE : device.port || names[0] || NET;
  };
  const applyPortChoice = () => {
    if (portSel.value.startsWith(USB)) ((device.conn = 'usb'), (device.usbDevice = portSel.value.slice(USB.length) || undefined));
    else if (portSel.value === NET) device.conn = 'tcp';
    else if (portSel.value === NET_WS) device.conn = 'ws';
    else if (portSel.value === REMOTE) device.conn = 'remote';
    else if (portSel.value) ((device.conn = 'serial'), (device.port = portSel.value));
    deviceChanged();
  };
  portSel.addEventListener('change', applyPortChoice);
  const loadPorts = async () => {
    try {
      ports = await machine.ports();
      const usb = device.fw === 'plugin' ? getPluginDriver(device.driver)?.manifest.driver?.transport.usb : undefined;
      usbList = usb ? await machine.usbDevices(usb.ids) : [];
    } catch (e) {
      notify(t('Schnittstellen konnten nicht gelesen werden: {error}', { error: tBackend(String(e)) }), true);
    }
    fillPorts();
  };
  if (isTauri()) loadPorts();
  else fillPorts();

  const refresh = () => {
    const [stateLabel, cls] = stateText();
    stTxt.textContent = stateLabel + (machine.connected ? ` · ${machine.where}` : '');
    dot.className = `dot ${cls}`;
    // As the controller counts it (#681): the reported position is kept in app coordinates
    const w = machine.connected ? machine.status.wpos : null;
    const p = w ? toMachine(device, { x: w[0], y: w[1] }) : null;
    posTxt.textContent = p ? `X ${dec(p.x.toFixed(2))}  Y ${dec(p.y.toFixed(2))}` : '';
    devSel.disabled = machine.connected || machine.connecting || machine.fire.locked;
    const on = machine.connected,
      busy = machine.running || !!uploading || machine.fire.locked;
    connBtn.textContent = on ? t('Trennen') : machine.connecting ? t('Verbinde …') : t('Verbinden');
    connBtn.disabled = machine.connecting || (!isTauri() && !on) || (!on && machine.fire.locked);
    portSel.disabled = on || machine.connecting || !isTauri();
    refreshBtn.disabled = portSel.disabled;
    for (const b of [startB, frameB, contourB, homeB, originB]) b.disabled = !on || busy;
    // A running continuous frame is ended with the button that started it
    const looping = frameLooping();
    frameB.classList.toggle('cur', looping === 'frame');
    contourB.classList.toggle('cur', looping === 'contour');
    if (looping) (looping === 'frame' ? frameB : contourB).disabled = !on;
    pauseB.disabled = !on || machine.fire.locked;
    stopB.disabled = !on;
    const driverExt = device.fw === 'plugin' ? `.${getPluginDriver(device.driver)?.manifest.driver?.file?.ext ?? 'bin'}` : '';
    saveB.lastChild!.textContent = device.fw === 'ruida' ? '.rd' : driverExt || 'G-Code';
    saveB.title = device.fw === 'ruida' ? t('Als Ruida-Datei (.rd) speichern') : driverExt ? t('Job als Datei ({ext}) speichern', { ext: driverExt }) : t('G-Code speichern');
    ruidaMemB.hidden = device.fw !== 'ruida';
    ruidaMemB.disabled = !on || busy;
    const hold = machine.status.state.startsWith('Hold');
    pauseB.lastChild!.textContent = hold ? t('Weiter') : t('Pause');
    setIcon(pauseB.firstChild as HTMLElement, hold ? 'play' : 'pause');
    const pr = machine.progress;
    const stored = machine.storedJob;
    const showProg = (!!pr && !machine.jobIsFrame) || !!stored || !!uploading;
    bar.hidden = progTxt.hidden = !showProg;
    const el = (since: number) => t('{time} vergangen', { time: formatDuration((performance.now() - since) / 1000) });
    if (uploading) {
      const f = uploading.total ? uploading.sent / uploading.total : 0;
      (bar.firstChild as HTMLElement).style.width = `${(f * 100).toFixed(1)}%`;
      progTxt.textContent = t('Lade auf die Steuerung … {pct} %', { pct: Math.floor(f * 100) });
    } else if (stored) {
      const f = (machine.status.sd?.pct ?? 0) / 100;
      (bar.firstChild as HTMLElement).style.width = `${(f * 100).toFixed(1)}%`;
      progTxt.textContent = `${Math.floor(f * 100)} % · ${t('läuft auf der Steuerung')} · ${el(stored.started)}`;
    } else if (pr && showProg) {
      const f = pr.total ? pr.acked / pr.total : 0;
      (bar.firstChild as HTMLElement).style.width = `${(f * 100).toFixed(1)}%`;
      const rest = machine.remaining();
      progTxt.textContent = `${Math.floor(f * 100)} % · ${el(machine.jobStarted)}${rest !== null ? t(' · noch etwa {rest}', { rest: formatDuration(rest) }) : ''}${pr.errors ? tn(' · {n} Fehler|one', ' · {n} Fehler', pr.errors) : ''}`;
    }
    // Nachsteuern: nur GRBL-Familie; Ov meldet die Steuerung nur ab und zu
    ovBox.hidden = !on || !fw().overrides;
    if (busy && !ovOpened) ((ovBox as HTMLDetailsElement).open = true), (ovOpened = true);
    if (!busy) ovOpened = false;
    const ov = machine.status.ov;
    ovVal.feed.textContent = `${ov ? ov[0] : 100} %`;
    ovVal.power.textContent = `${ov ? ov[2] : 100} %`;
    ovVal.feed.classList.toggle('changed', !!ov && ov[0] !== 100);
    ovVal.power.classList.toggle('changed', !!ov && ov[2] !== 100);
    rapidBtns.forEach((b, i) => b.classList.toggle('cur', (ov ? ov[1] : 100) === [25, 50, 100][i]));
    airBtn.classList.toggle('cur', /[FM]/.test(machine.status.acc));
    const pins = on ? pinNames(machine.status.pins) : [];
    pinTxt.textContent = pins.length ? t('Aktive Eingänge: {pins}', { pins: pins.join(', ') }) : '';
    pinTxt.hidden = !pins.length;
    startFrom.value = device.startFrom;
    originBtns.forEach((b, k) => b.classList.toggle('cur', k === device.jobOrigin));
    originGrid.classList.toggle('disabled', device.startFrom === 'absolute');
    framePointerB.classList.toggle('cur', device.frameView !== 'tool');
    frameToolB.classList.toggle('cur', device.frameView === 'tool');
    frameViewRow.hidden = !device.pointerOffset?.enabled;
  };
  machine.on((e) => {
    if (e.type === 'done') notify(e.message, !e.ok);
    if (e.type === 'config' || e.type === 'connection') fillOutputs();
    if (e.type !== 'line') refresh();
  });
  uploadListeners.add(refresh);
  frameLoopListeners.add(refresh);
  // A driver with USB lists its own devices, so they are read again for the chosen device
  const usbDriver = () => device.fw === 'plugin' && !!getPluginDriver(device.driver)?.manifest.driver?.transport.usb;
  deviceListeners.add(() => (fillDevices(), isTauri() && usbDriver() ? void loadPorts() : fillPorts(), refresh()));
  fillDevices();
  // Fortschrittstext auch ohne neue Ereignisse aktualisieren (vergangene Zeit)
  setInterval(() => machine.running && refresh(), 1000);
  refresh();
  return root;
}
