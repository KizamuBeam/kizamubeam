// Running jobs: checks before start, upload, start, frame and continuous frame, G-code file, estimate.
import { learnEvent } from '../learnEvents';
import { version as APP_VERSION } from '../../package.json';
import { BedCheck, Box, Job, Moves, type PreparedGCode, buildJob, burns, checkBed, estimate, formatDuration, frameGCode, liveStatus, prepareGCode, sameMoves, sanitizeRuidaFilename, scanOffsetAt, startHere } from '../gcode';
import { DEFAULT_TARGET, analyzePlayback } from '../previewPlayback';
import { type Doc, type ImageLayer, type Layer, type Obj } from '../model';
import { type Editor } from '../editor';
import { type EstimateContext } from '../plugins/context';
import { FluidFs, airProblem, listCmd, parseFileList } from '../fluidnc';
import { confirmAsync } from '../confirmDialog';
import { dec, t, tBackend, tn } from '../i18n';
import { electricityCurrency, electricityTariffText, energyDraft, estimateEnergy, parseEnergyNumber } from '../energy';
import { fireLockMessage } from '../fire';
import { getPluginDriver } from '../plugins/registry';
import { isNightly } from '../updates';
import { loadCheckSettings } from '../check';
import { machine } from '../machine';
import { native } from '../native';
import { openCheck } from '../checkPanel';
import { remoteFrame, remoteJob } from '../remote';
import { saveBinary, saveText } from '../files';
import { device, deviceChanged, effOrder, fw, notify, store } from './state';

// ---------- Job ----------

/**
 * Woher ein Job kommt: normalerweise das Dokument im Editor, beim Materialtest ein eigenes Testdokument
 * mit eigenen Layern, das nie auf der Arbeitsfläche erscheint.
 */
export interface JobSource {
  doc: Doc;
  layer: (i: number) => Layer;
  imgLayer: (i: number) => ImageLayer;
  /** Name in der G-Code-Datei und Vorschlag für den Dateinamen */
  name: string;
  /** Farbe je Layer in der Vorschau */
  color: (i: number) => string;
  /** Only these top-level objects (remote jobs with "selection only"); default: all */
  only?: Obj[] | null;
  /** Keep parts outside the work area (pass-through mode) */
  noPark?: boolean;
}

export async function makeJob(ed: Editor, forPreview: boolean, src?: JobSource, overlay = false, scanOffset?: boolean): Promise<Job> {
  const pos = machine.status.wpos;
  return buildJob({
    doc: src?.doc ?? ed.doc,
    layer: src?.layer ?? ((i) => ed.layer(i)),
    imgLayer: src?.imgLayer ?? ((i) => ed.imgLayer(i)),
    device,
    order: effOrder(),
    only: src ? (src.only ?? null) : device.cutSelected ? ed.sel : null,
    position: pos ? { x: pos[0], y: pos[1] } : null,
    forPreview,
    overlay,
    scanOffset,
    noPark: src?.noPark,
  });
}

export function nothingToDo(job: Job): boolean {
  if (job.moves.n) return false;
  notify(device.cutSelected ? t('Nichts zu lasern: Die Auswahl ist leer oder liegt nur auf Layern ohne Ausgabe.') : t('Nichts zu lasern: Keine Objekte auf Layern mit Ausgabe.'), true);
  return true;
}

/** Fahrwege des Jobs gegen den Arbeitsbereich prüfen, mit dem Werkstück-Nullpunkt, den die Steuerung meldet */
export const bedCheck = (ed: Editor, job: Job): BedCheck => checkBed(job.travel, ed.doc.bed, device, machine.workOffset());

export const mm = (v: number) => dec(v.toFixed(1));
const range = (b: Box) => ({ x0: mm(b.x0), x1: mm(b.x1), y0: mm(b.y0), y1: mm(b.y1) });

/** Warnung zur Prüfung (null = alles im Arbeitsbereich) */
export function bedProblem(ed: Editor, job: Job, c = bedCheck(ed, job)): string | null {
  const { w, h: bh } = ed.doc.bed;
  if (c.kind === 'ok') return null;
  if (c.kind === 'unknown')
    return (
      t('Start ab Benutzer-Ursprung: Die Steuerung hat noch nicht gemeldet, wo der Ursprung liegt. Ob der Job im Arbeitsbereich ({w} × {bh} mm) bleibt, lässt sich deshalb nicht prüfen.', { w, bh }) +
      '\n' +
      t('Vom Ursprung aus reicht er von X {x0} … {x1}, Y {y0} … {y1} mm (inkl. Überfahrweg).', range(job.travel!))
    );
  const o = machine.workOffset();
  return (
    t('Der Job reicht über den Arbeitsbereich ({w} × {bh} mm) hinaus:', { w, bh }) +
    '\n' +
    (c.measured && o && (o.x || o.y)
      ? t('Mit dem Ursprung der Steuerung (X {ox}, Y {oy}) liegen die Fahrwege bei X {x0} … {x1}, Y {y0} … {y1} mm Maschinenkoordinaten (inkl. Überfahrweg).', { ox: mm(o.x), oy: mm(o.y), ...range(c.box) })
      : t('X {x0} … {x1}, Y {y0} … {y1} mm (inkl. Überfahrweg).', range(c.box)))
  );
}

/** Liegt der Job (inkl. Überfahrwegen) im Arbeitsbereich? Sonst deutlich warnen und nachfragen (async: die Rückfrage wartet wirklich). */
async function boundsOk(ed: Editor, job: Job): Promise<boolean> {
  const c = bedCheck(ed, job);
  const why = bedProblem(ed, job, c);
  if (!why) return true;
  const hint =
    c.kind === 'unknown'
      ? t('Prüfe vor dem Start, dass vom Ursprung aus genug Platz ist, zum Beispiel mit dem Rahmen.') +
        (liveStatus(fw()) ? ' ' + t('Den Ursprung meldet die Steuerung meist nach wenigen Sekunden, dann prüft KizamuBeam selbst.') : '')
      : device.startFrom === 'user'
        ? t('Wahrscheinlich ist der Ursprung falsch gesetzt oder der Job-Ursprung passt nicht dazu.')
        : '';
  notify(why.split('\n')[0], true);
  return await confirmAsync(t('⚠ Achtung') + '\n\n' + why + (hint ? '\n\n' + hint : '') + '\n\n' + t('Trotzdem starten?'), { focus: 'cancel' });
}

/** Konstruktion prüfen vor dem Start: bei Fehlern oder Warnungen nachfragen, sonst die Stellen zeigen */
async function designOk(ed: Editor): Promise<boolean> {
  if (!loadCheckSettings().beforeLaser) return true;
  let xs = ed.runCheck().filter((x) => x.level !== 'info');
  if (device.cutSelected) xs = xs.filter((x) => x.objs.some((o) => ed.sel.includes(o)));
  if (!xs.length) return true;
  const lines = xs.slice(0, 6).map((x) => '• ' + x.msg);
  if (xs.length > 6) lines.push(tn('… und {n} weitere|one', '… und {n} weitere', xs.length - 6));
  const ok = await confirmAsync(
    tn('Konstruktion prüfen hat {n} Problem gefunden:', 'Konstruktion prüfen hat {n} Probleme gefunden:', xs.length) +
      '\n\n' + lines.join('\n') + '\n\n' + t('Trotzdem starten? (Abbrechen zeigt die Stellen im Fenster Prüfung.)'), { focus: 'cancel' });
  if (!ok) openCheck();
  return ok;
}

/** Warum gerade kein Job oder Rahmen laufen kann (null = es geht) */
export function runBlocker(): string | null {
  if (machine.fire.locked) return fireLockMessage();
  if (device.startLocked) return t('Der Start ist in den Geräteeinstellungen gesperrt.');
  if (!machine.connected) return t('Nicht verbunden.');
  if (machine.running || uploading) return t('Es läuft bereits ein Auftrag.');
  if (machine.remote) {
    // The host checks alarm state, start position and work area with its own device
    if (machine.remote.role === 'viewer') return t('Nur zuschauen: Der Host hat diesem Rechner die Rolle „Zuschauer“ gegeben.');
    if (machine.remote.state && !machine.remote.state.machine.connected) return t('Der Host ist gerade nicht mit dem Laser verbunden.');
    return null;
  }
  if (machine.status.state.startsWith('Alarm'))
    return fw().unlock
      ? t('Die Maschine ist im Alarmzustand. Erst referenzieren (Home) oder entsperren ({unlock}).', { unlock: fw().unlock! })
      : t('Die Maschine ist im Alarmzustand. Erst referenzieren (Home).');
  if (device.startFrom === 'current' && !machine.status.wpos) return t('Die aktuelle Position ist noch nicht bekannt.');
  return null;
}

/** Air Assist ist auf einem Layer an, die FluidNC-Konfiguration hat aber keinen passenden Ausgang: nachfragen */
async function airOk(job: Job): Promise<boolean> {
  if (!job.air.length || !machine.fluid) return true;
  const why = airProblem(machine.fluid.values, device.airCmd);
  return !why || await confirmAsync(t('⚠ Achtung') + '\n\n' + why + '\n\n' + t('Trotzdem starten?'), { focus: 'cancel' });
}

/** Datei, unter der Jobs auf SD-Karte/Flash landen; wird jedes Mal überschrieben */
const JOB_FILE = 'kizamubeam.gcode';

/**
 * Dateiname für Steuerungs-Uploads (#08): ohne Inkrement unverändert (überschreibt wie bisher),
 * mit Inkrement Zähler-Suffix vor der Endung. Reine Vorschau ohne Nebeneffekt.
 */
export function suggestStoredName(base: string): string {
  if (!device.uploadIncrement) return base;
  const n = device.uploadCounter ?? 0;
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : '';
  return `${stem}_${n}${ext}`;
}

/** Wie suggestStoredName, zählt den Geräte-Zähler danach hoch (persistiert via deviceChanged) */
export function confirmStoredName(base: string): string {
  const name = suggestStoredName(base);
  if (device.uploadIncrement) {
    device.uploadCounter = (device.uploadCounter ?? 0) + 1;
    deviceChanged();
  }
  return name;
}
/** Fortschritt beim Hochladen auf die Steuerung */
export let uploading: { sent: number; total: number } | null = null;
export const uploadListeners = new Set<() => void>();
const uploadChanged = () => uploadListeners.forEach((f) => f());

/**
 * G-Code auf SD-Karte oder Flash der FluidNC-Steuerung laden und die Größe in der Dateiliste prüfen.
 * Liefert die Größe in Bytes oder null (Fehler schon gemeldet).
 */
export async function uploadGCode(g: PreparedGCode, fs: FluidFs, file: string): Promise<number | null> {
  const where = fs === 'sd' ? t('SD-Karte') : t('Flash');
  if (uploading) return notify(t('Es wird schon eine Datei hochgeladen.'), true), null;
  uploading = { sent: 0, total: 1 };
  uploadChanged();
  let size = 0;
  try {
    size = await machine.upload(device, fs, file, g, (sent, total) => ((uploading = { sent, total }), uploadChanged()));
  } catch (e) {
    notify(t('Hochladen auf die {where} fehlgeschlagen: {error}', { where, error: (e as Error).message }), true);
    return null;
  } finally {
    uploading = null;
    uploadChanged();
  }
  // Angekommen? Größe in der Dateiliste vergleichen (fehlt die Datei in der Liste, trotzdem weiter)
  const f = parseFileList(await machine.query([listCmd(fs)], 4000, true)).find((x) => x.name.replace(/^\//, '') === file);
  if (f && f.size !== size) {
    notify(t('Die Datei auf der {where} ist unvollständig ({got} von {size} Bytes).', { where, got: f.size, size }), true);
    return null;
  }
  machine.log(t('{file} auf die {where} geladen ({size} kB).', { file, where, size: Math.ceil(size / 1024) }));
  return size;
}

/** Job senden: vom Rechner aus oder (FluidNC, Einstellung „Job ausführen“) erst hochladen und auf der Steuerung starten */
export async function runGCode(g: PreparedGCode): Promise<boolean> {
  if (device.runFrom === 'stream' || fw().read !== 'fluidnc') return machine.runPrepared(g);
  const file = confirmStoredName(JOB_FILE);
  if ((await uploadGCode(g, device.runFrom, file)) === null) return false;
  await machine.runStored(device.runFrom, file);
  return true;
}

/** Aktuellen Job berechnen und als Datei auf die Steuerung laden (ohne zu starten) */
export async function uploadJob(ed: Editor, fs: FluidFs, file: string): Promise<number | null> {
  if (machine.remote) return notify(t('Über einen anderen KizamuBeam nicht möglich.'), true), null;
  const job = await makeJob(ed, false);
  if (nothingToDo(job)) return null;
  job.warnings.forEach((w) => notify(w));
  const g = await prepareGCode(job, device, estimate(job.moves, device), undefined, (i) => ed.layer(i));
  return uploadGCode(g, fs, confirmStoredName(file));
}

/** Nightly builds remind once per session that they are untested on hardware */
let nightlyWarned = false;

function canRun(): boolean {
  const why = runBlocker();
  if (why) notify(why, true);
  else if (isNightly(APP_VERSION) && !nightlyWarned) {
    nightlyWarned = true;
    notify(t('Nightly-Build {version}: nicht an echter Hardware getestet. Ersten Job bitte beobachten.', { version: APP_VERSION }));
  }
  return !why;
}

/** Nach Rückfragen (die jetzt wirklich warten) prüfen, ob der Start noch möglich ist: Verbindung, Alarm, laufender Auftrag */
function stillRunnable(): boolean {
  const why = runBlocker();
  if (why) notify(why, true);
  return !why;
}

export async function startJob(ed: Editor, src?: JobSource) {
  if (!canRun()) return;
  if (machine.remote) {
    if (!src && !(await designOk(ed))) return;
    if ((await remoteJob(ed, src, device.cutSelected, notify)) && !src) ed.afterJob();
    return;
  }
  const job = await makeJob(ed, false, src);
  if (nothingToDo(job) || (!src && !(await designOk(ed))) || !(await boundsOk(ed, job)) || !(await airOk(job))) return;
  if (!stillRunnable()) return;
  job.warnings.forEach((w) => notify(w));
  const est = estimate(job.moves, device);
  const g = await prepareGCode(job, device, est, src?.name, src?.layer ?? ((i) => ed.layer(i)));
  notify(t('Job gestartet, geschätzt {total}.', { total: formatDuration(est.total) }));
  learnEvent('start');
  if ((await runGCode(g)) && !src) ed.afterJob();
}

/**
 * Start a job that was computed elsewhere (pass-through sections): same checks as startJob except the design
 * check, which the caller runs once with designOk. Returns true if the job was sent.
 */
export async function startPreparedJob(ed: Editor, job: Job, name: string, layer?: (i: number) => Layer): Promise<boolean> {
  if (!canRun()) return false;
  if (machine.remote) return notify(t('Durchschubmodus geht über einen anderen KizamuBeam noch nicht.'), true), false;
  if (nothingToDo(job) || !(await boundsOk(ed, job)) || !(await airOk(job))) return false;
  if (!stillRunnable()) return false;
  job.warnings.forEach((w) => notify(w));
  const est = estimate(job.moves, device);
  const g = await prepareGCode(job, device, est, name, layer ?? ((i) => ed.layer(i)));
  notify(t('Job gestartet, geschätzt {total}.', { total: formatDuration(est.total) }));
  return runGCode(g);
}

/** Frame of a job that was computed elsewhere (pass-through sections), after the work-area check */
export async function framePreparedJob(ed: Editor, job: Job, contour: boolean): Promise<boolean> {
  if (!canRun()) return false;
  if (machine.remote) return notify(t('Durchschubmodus geht über einen anderen KizamuBeam noch nicht.'), true), false;
  if (!job.bounds) return (nothingToDo(job), false);
  if (!(await boundsOk(ed, job)) || !canRun()) return false;
  return runFrame(job, contour);
}

/** Konstruktion prüfen vor einem Job, den der Aufrufer selbst startet (Durchschubmodus) */
export const checkDesignBeforeRun = (ed: Editor) => designOk(ed);

/**
 * „Start Here“: den Job ab einer Stelle der Vorschau lasern. preview sind die Bewegungen der Vorschau,
 * die Stelle ist Bewegung i bei Anteil frac. Der Job wird neu berechnet und muss zur Vorschau passen.
 */
export async function startJobAt(ed: Editor, preview: Moves, i: number, frac: number, src?: JobSource): Promise<boolean> {
  if (!canRun()) return false;
  if (machine.remote) return notify(t('„Start hier“ geht über einen anderen KizamuBeam noch nicht.'), true), false;
  const job = await makeJob(ed, false, src);
  if (nothingToDo(job) || (!src && !(await designOk(ed))) || !(await boundsOk(ed, job)) || !(await airOk(job))) return false;
  if (!stillRunnable()) return false;
  // Die Vorschau zeigt Füllungen ohne Scan-Versatz: mit demselben Job ohne Versatz vergleichen. Der Index i passt
  // nur dann auch zum verschobenen Job, wenn jeder Zug bis auf diesen Versatz gleich ist.
  const plain = device.scanOffset?.enabled ? await makeJob(ed, false, src, false, false) : job;
  const a = job.moves,
    p = plain.moves;
  let lim = 1e-6;
  for (let j = 0; j < a.n; j++) if (a.f[j] > 0 && a.s[j] > 0) lim = Math.max(lim, Math.abs(scanOffsetAt(device.scanOffset, a.f[j])) + 1e-6);
  let aligned = p.n === a.n;
  for (let j = 0; aligned && j < a.n; j++) aligned = a.f[j] === p.f[j] && a.s[j] === p.s[j] && a.layer[j] === p.layer[j] && Math.hypot(a.x[j] - p.x[j], a.y[j] - p.y[j]) <= lim;
  if (!sameMoves(preview, p, plain.offset) || !aligned) {
    notify(t('Die Vorschau passt nicht mehr zum Job (z. B. weil sich die Laserposition geändert hat). Bitte die Vorschau neu öffnen.'), true);
    return false;
  }
  const total = estimate(job.moves, device).total;
  job.moves = startHere(job.moves, i, frac);
  if (!burns(job.moves)) {
    notify(t('Ab dieser Stelle gibt es nichts mehr zu lasern.'), true);
    return false;
  }
  job.warnings.forEach((w) => notify(w));
  const est = estimate(job.moves, device);
  const at = formatDuration(Math.max(0, total - est.total));
  const g = await prepareGCode(job, device, est, t('{name} ab {at}', { name: src?.name ?? 'KizamuBeam', at }), src?.layer ?? ((i) => ed.layer(i)));
  notify(t('Job ab {at} gestartet, geschätzt {total}.', { at, total: formatDuration(est.total) }));
  return runGCode(g);
}

/** One frame lap; true if it was started. Later laps of a continuous frame stop instead of asking about the work area. */
async function frameOnce(ed: Editor, contour: boolean, src: JobSource | undefined, first: boolean): Promise<boolean> {
  if (!canRun()) return false;
  if (machine.remote) return remoteFrame(ed, src, device.cutSelected, contour, notify);
  const ticket = machine.frameTicket();
  const framingDevice = device;
  const job = await makeJob(ed, false, src);
  if (!job.bounds) return (nothingToDo(job), false);
  if (first) {
    if (!(await boundsOk(ed, job))) return false;
  } else {
    const why = bedProblem(ed, job);
    if (why) return (notify(t('Rahmen wiederholen beendet: {why}', { why: why.split('\n')[0] }), true), false);
  }
  if (ticket !== machine.frameTicket() || framingDevice !== device || !canRun()) return false;
  return runFrame(job, contour);
}

/** Shared dispatch; capture on the machine host and only after any confirmation. */
export async function runFrame(job: Job, contour: boolean, d = device): Promise<boolean> {
  const ticket = machine.frameTicket();
  const start = await machine.prepareFramePosition(d);
  if (ticket !== machine.frameTicket() || d.id !== device.id || d.fw !== device.fw || runBlocker()) return false;
  const frame = frameGCode(job, d, contour, start);
  return frame ? machine.runFrame(frame.lines, frame.returnAt) : false;
}

/** Running continuous frame (#503); `end` asks it to stop after the current lap */
let frameLoop: { contour: boolean; end: boolean } | null = null;
export const frameLoopListeners = new Set<() => void>();
const frameLoopChanged = () => frameLoopListeners.forEach((f) => f());
/** Menu and command list: switch "Repeat frame" on or off */
export function toggleFrameRepeat() {
  device.frameRepeat = !device.frameRepeat;
  deviceChanged();
}
/** Kind of the running continuous frame, or null */
export const frameLooping = (): 'frame' | 'contour' | null => (frameLoop ? (frameLoop.contour ? 'contour' : 'frame') : null);

/** Wait until the lap has been sent and acknowledged. A remote host reports the start with a delay. */
function lapDone(poll: number): Promise<void> {
  return new Promise((resolve) => {
    const t0 = performance.now();
    let seen = machine.running;
    const id = setInterval(() => {
      if (machine.running) seen = true;
      if (!machine.connected || (!machine.running && (seen || performance.now() - t0 > 2000))) {
        clearInterval(id);
        resolve();
      }
    }, poll);
  });
}

/**
 * Continuous frame loop (#503): runs `lap` until the loop is ended (frameJob again: after the current lap), Stop, a failed
 * job, a disconnect, a lap that does not start, or the time limit. Exported for tests.
 */
export async function runFrameLoop(lap: (first: boolean) => Promise<boolean>, contour: boolean, minutes: number, poll = 100) {
  if (frameLoop) return;
  const loop: { contour: boolean; end: boolean } = { contour, end: false };
  frameLoop = loop;
  const off = machine.on((e) => {
    if (e.type === 'stop' || (e.type === 'done' && !e.ok) || (e.type === 'connection' && !machine.connected)) loop.end = true;
  });
  const until = minutes > 0 ? performance.now() + minutes * 60_000 : Infinity;
  frameLoopChanged();
  try {
    for (let first = true; !loop.end; first = false) {
      if (!(await lap(first))) break;
      await lapDone(poll);
      if (!loop.end && performance.now() >= until) {
        notify(t('Rahmen wiederholen nach {n} min beendet.', { n: minutes }));
        break;
      }
    }
  } finally {
    off();
    frameLoop = null;
    frameLoopChanged();
  }
}

/**
 * Frame or contour of the job. With "Repeat frame" (device.frameRepeat) it runs in a loop that is recomputed every lap,
 * so moved objects show up on the next lap. Clicking Frame or Contour again ends the loop after the current lap,
 * Stop ends it at once.
 */
export async function frameJob(ed: Editor, contour: boolean, src?: JobSource, repeat = device.frameRepeat) {
  if (frameLoop) {
    frameLoop.end = true;
    frameLoopChanged();
    return;
  }
  learnEvent('frame');
  if (!repeat) return void (await frameOnce(ed, contour, src, true));
  await runFrameLoop((first) => frameOnce(ed, contour, src, first), contour, device.frameRepeatMinutes);
}

export async function saveGCode(ed: Editor, src?: JobSource) {
  const job = await makeJob(ed, false, src);
  if (nothingToDo(job)) return;
  if (device.startFrom === 'current') notify(t('Hinweis: Die Datei enthält die aktuelle Laserposition als Startpunkt.'));
  const g = await prepareGCode(
    job,
    device,
    estimate(job.moves, device),
    src?.name,
    src?.layer ?? ((i) => ed.layer(i)),
    device.fw === 'ruida' ? { filename: src?.name || 'KIZAMU' } : undefined,
  );
  const slug = src ? src.name.toLowerCase().replace(/[^a-z0-9äöüß]+/g, '-') : 'projekt';
  if (device.fw === 'plugin' && g.driver) {
    // Driver plugin (#616): the bytes its encodeJob gives, in its own file type
    const drv = getPluginDriver(device.driver);
    const file = drv?.manifest.driver?.file ?? { ext: 'bin', label: drv?.name ?? t('Treiber-Plugin') };
    try {
      const { driverArgs } = await import('../machine');
      const buf = await native<ArrayBuffer>('driver_encode', { driver: await driverArgs(device), input: g.driver, bedW: device.bedW, bedH: device.bedH });
      if ((await saveBinary(`${slug}.${file.ext}`, `${file.label} (.${file.ext})`, file.ext, new Uint8Array(buf))) && !src) ed.afterJob();
    } catch (e) {
      notify(tBackend(String(e instanceof Error ? e.message : e)));
    }
    return;
  }
  if (device.fw === 'ruida') {
    const name = `${slug}.rd`;
    const saved = g.ruida
      ? await saveBinary(name, 'Ruida (.rd)', 'rd', g.ruida)
      : (await native<string | null>('ruida_save', { id: g.id, defaultName: name, filterName: 'Ruida (.rd)' })) !== null;
    if (saved && !src) ed.afterJob();
    return;
  }
  const name = `${slug}.gcode`;
  const saved = g.lines
    ? await saveText(name, 'G-Code', 'gcode', 'text/plain', g.lines.join('\n') + '\n')
    : (await native<string | null>('gcode_save', { id: g.id, defaultName: name, filterName: 'G-Code' })) !== null;
  if (saved && !src) ed.afterJob();
}

export async function uploadRuidaToController(ed: Editor, src?: JobSource) {
  if (!canRun()) return;
  const job = await makeJob(ed, false, src);
  if (nothingToDo(job) || (!src && !(await designOk(ed))) || !(await boundsOk(ed, job)) || !(await airOk(job))) return;
  const defName = suggestStoredName(sanitizeRuidaFilename(src?.name || 'KIZAMU'));
  const raw = prompt(t('Dateiname im Ruida-Speicher (max. 8 Zeichen, A–Z / 0–9):'), defName);
  if (!raw) return;
  const fname = sanitizeRuidaFilename(raw);
  job.warnings.forEach((w) => notify(w));
  const est = estimate(job.moves, device);
  const g = await prepareGCode(job, device, est, fname, src?.layer ?? ((i) => ed.layer(i)), { filename: fname, upload: true });
  const ok = await machine.runPrepared(g);
  if (ok && fname === suggestStoredName(fname)) confirmStoredName(fname);
  if (ok && !src) ed.afterJob();
}

/** Job und Zeitschätzung des Dokuments ohne Ausgabe (für KI-Agenten) */
export async function jobInfo(ed: Editor) {
  const job = await makeJob(ed, true);
  return { job, est: job.moves.n ? estimate(job.moves, device) : null, device };
}

/**
 * Job estimate of some top-level objects as the Preview computes it (analyzer plugins, host.context("estimate")):
 * one job per page, summed. Null when nothing would be lasered.
 */
export async function estimateFor(ed: Editor, parts: { page: number; objs: Obj[] }[]): Promise<EstimateContext | null> {
  const r = (v: number, k = 1000) => Math.round(v * k) / k;
  const tariff = parseEnergyNumber(electricityTariffText());
  let out: EstimateContext | null = null;
  const layers = new Map<number, number>();
  let kWh: number | null = 0;
  for (const { page, objs } of parts) {
    if (!objs.length || !ed.doc.pages[page]) continue;
    // Another page: the same document with that page's objects (buildJob reads doc.objs for image cut contours)
    const doc = page === ed.doc.page ? ed.doc : (Object.create(ed.doc, { objs: { value: ed.doc.pages[page].objs } }) as Doc);
    const job = await makeJob(ed, true, { doc, layer: (i) => ed.layer(i), imgLayer: (i) => ed.imgLayer(i), name: '', color: () => '', only: objs });
    if (!job.moves.n) continue;
    const est = estimate(job.moves, device);
    const play = analyzePlayback(job.moves, est, { engrave: 1, cut: 1, smooth: false, target: DEFAULT_TARGET });
    const energy = estimateEnergy(job.moves, est, job.air, energyDraft(device.energy));
    for (const lt of play.layerTimes) layers.set(lt.layer, (layers.get(lt.layer) ?? 0) + lt.seconds);
    kWh = kWh === null || energy.total === null ? null : kWh + energy.total;
    const b = job.bounds;
    const o: EstimateContext = (out ??= {
      seconds: 0, laserSeconds: 0, travelSeconds: 0, engraveSeconds: 0, cutSeconds: 0, cutLength: 0, rapidLength: 0, bounds: null, layers: [],
      energy: { kWh: null, cost: null, currency: electricityCurrency() },
    });
    o.seconds += est.total;
    o.laserSeconds += energy.durations.laser;
    o.travelSeconds += play.processTimes.travel;
    o.engraveSeconds += play.processTimes.engrave;
    o.cutSeconds += play.processTimes.cut;
    o.cutLength += est.cutLength;
    o.rapidLength += est.rapidLength;
    if (b) o.bounds = o.bounds ? { x0: Math.min(o.bounds.x0, b.x0), y0: Math.min(o.bounds.y0, b.y0), x1: Math.max(o.bounds.x1, b.x1), y1: Math.max(o.bounds.y1, b.y1) } : { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 };
  }
  if (!out) return null;
  const o: EstimateContext = out;
  for (const k of ['seconds', 'laserSeconds', 'travelSeconds', 'engraveSeconds', 'cutSeconds', 'cutLength', 'rapidLength'] as const) o[k] = r(o[k]);
  if (o.bounds) o.bounds = { x0: r(o.bounds.x0), y0: r(o.bounds.y0), x1: r(o.bounds.x1), y1: r(o.bounds.y1) };
  o.layers = [...layers].sort((a, b) => a[0] - b[0]).map(([layer, seconds]) => ({ layer, name: ed.layer(layer).name, seconds: r(seconds) }));
  o.energy = { kWh: kWh === null ? null : r(kWh, 1e6), cost: kWh === null || tariff === null ? null : r(kWh * tariff, 1e4), currency: electricityCurrency() };
  return o;
}

/** Alle Geräte und die ID des gewählten */
export const deviceList = () => ({ devices: store.devices, current: device.id });
