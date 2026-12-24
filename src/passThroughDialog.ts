// Dialog "Pass-through mode": guides through lasering a long workpiece in sections (core in passThrough.ts).
// 1. Direction and section length, optional registration crosses; 2. per section frame and start;
// 3. before each further section: push the material on, measure the crosses with the laser dot, run corrected.
import { Editor } from './editor';
import { check } from './arrayDialogs';
import { cameraViews } from './cameraui';
import { confirmAsync } from './confirmDialog';
import { h } from './dom';
import { Job, jogLines, moveLines, pointerGCode, rotaryOn } from './gcode';
import { dec, t, tn } from './i18n';
import { checkDesignBeforeRun, device, framePreparedJob, JobSource, makeJob, setStartFrom, startPreparedJob } from './laser';
import { machine } from './machine';
import { IDENT, Mat } from './mat';
import { isCutLayer, layerLabel, Pt } from './model';
import { designToMachine, Fit, fitTransform, machineToDesign } from './printcut';
import {
  crossObj, DBox, DEFAULT_PASS, expectedMarks, jobDesignBox, markCenters, marksInDesign, maxLength, PassPlan, PassProblem, PassSettings, planSections,
  sectionJob, sectionRange,
} from './passThrough';

const KEY = 'kizamubeam.passthrough';

interface Stored extends PassSettings {
  power: number;
  step: number;
}

function load(): Stored {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { ...DEFAULT_PASS, power: 1, step: 1, ...(s && typeof s === 'object' ? s : {}) };
  } catch {
    return { ...DEFAULT_PASS, power: 1, step: 1 };
  }
}
function save(s: Stored) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage not available */
  }
}

const f1 = (v: number) => dec(v.toFixed(1));
const f2 = (v: number) => dec(v.toFixed(2));

/** Direction choices: which way the sections follow each other on the canvas */
const DIRS: { axis: PassSettings['axis']; dir: PassSettings['dir']; label: () => string; push: () => string }[] = [
  { axis: 'y', dir: 1, label: () => t('Von oben nach unten'), push: () => t('nach hinten (zur Oberkante der Arbeitsfläche)') },
  { axis: 'y', dir: -1, label: () => t('Von unten nach oben'), push: () => t('nach vorne (zur Unterkante der Arbeitsfläche)') },
  { axis: 'x', dir: 1, label: () => t('Von links nach rechts'), push: () => t('nach links') },
  { axis: 'x', dir: -1, label: () => t('Von rechts nach links'), push: () => t('nach rechts') },
];
const dirOf = (s: PassSettings) => DIRS.find((d) => d.axis === s.axis && d.dir === s.dir) ?? DIRS[0];

function problemText(p: PassProblem): string {
  switch (p.kind) {
    case 'length':
      return t('Abschnittslänge eingeben.');
    case 'window':
      return t('Der erste Abschnitt reicht bis {need} mm, die Arbeitsfläche ist in dieser Richtung nur {bed} mm lang. Abschnittslänge verkleinern oder das Design verschieben.', { need: f1(p.need), bed: f1(p.bed) });
    case 'start':
      return t('Das Design beginnt außerhalb der Arbeitsfläche. Den Anfang des Designs auf die Arbeitsfläche legen.');
    case 'across':
      return t('Quer zur Vorschubrichtung ist das Design {need} mm breit, die Arbeitsfläche aber nur {bed} mm.', { need: f1(p.need), bed: f1(p.bed) });
    case 'markRoom':
      return t('Für die Passerkreuze braucht das Design vor seinem Anfang {need} mm Platz auf der Arbeitsfläche: Nach dem Weiterschieben liegen die Kreuze dort. Design etwas verschieben oder Passerkreuze ausschalten.', { need: f1(p.need) });
    case 'markLength':
      return t('Die Abschnittslänge ist kleiner als der Abstand der Passerkreuze zur Kante.');
  }
}

export function openPassThroughDialog(ed: Editor) {
  const st = load();
  const bed = ed.doc.bed;
  const info = h('p', { class: 'note pc-info' });
  const say = (msg: string, err = false) => {
    info.textContent = msg;
    info.classList.toggle('error', err);
  };

  // ----- state -----
  let box: DBox | null = null;
  let plan: PassPlan | null = null;
  /** Full job of the design including the crosses, for the current plan */
  let full: Job | null = null;
  let fullKey = '';
  /** Next section to run (0-based) and the correction per section (design coordinates) */
  let cur = 0;
  const done = new Set<number>();
  const corr: Mat[] = [];
  /** Measured centres of the crosses before section cur (design coordinates), by index */
  const measured = new Map<number, Pt>();
  let fit: Fit | null = null;
  let dot = false;
  let busy = false;

  const src = (withMarks: boolean): JobSource => {
    const objs = device.cutSelected ? ed.doc.objs.filter((o) => ed.sel.includes(o)) : ed.doc.objs;
    const marks = withMarks && plan
      ? Array.from({ length: plan.n }, (_, k) => markCenters(plan!, st, k, bed)).flat().map((c, i) => crossObj(c, st.markSize, st.markLayer, t('Passerkreuz {n}', { n: i + 1 })))
      : [];
    return {
      doc: { ...ed.doc, objs: [...ed.doc.objs, ...marks] },
      layer: (i) => ed.layer(i),
      imgLayer: (i) => ed.imgLayer(i),
      name: 'KizamuBeam',
      color: () => '#000',
      only: [...objs, ...marks],
      noPark: true,
    };
  };
  const keyOf = () => JSON.stringify([st.axis, st.dir, st.length, st.marks, st.markSize, st.markInset, st.markGap, st.markLayer, box]);

  const blocker = (): string | null => {
    if (rotaryOn(device)) return t('Mit eingeschalteter Drehachse geht der Durchschubmodus nicht.');
    if (device.startFrom !== 'absolute') return t('Der Durchschubmodus braucht absolute Koordinaten: Jeder Abschnitt landet an derselben Stelle der Arbeitsfläche.');
    return null;
  };

  /** Recompute the extent of the design (one job without crosses) */
  async function measure() {
    if (blocker()) {
      box = null;
      plan = null;
      return render();
    }
    const job = await makeJob(ed, false, src(false));
    box = jobDesignBox(job, bed.h);
    if (box && !(st.length > 0)) st.length = Math.floor(maxLength(box, st, bed));
    replan();
  }
  function replan() {
    plan = box ? planSections(box, st, bed) : null;
    full = null;
    render();
  }
  async function fullJob(): Promise<Job> {
    const k = keyOf();
    if (!full || fullKey !== k) {
      full = await makeJob(ed, false, src(true));
      fullKey = k;
    }
    return full;
  }
  async function jobFor(k: number): Promise<Job | null> {
    if (!plan || plan.problems.length) return null;
    const job = sectionJob(await fullJob(), plan, k, corr[k] ?? IDENT, bed.h);
    if (!job.bounds) {
      say(t('In Abschnitt {n} gibt es nichts zu lasern.', { n: k + 1 }), true);
      return null;
    }
    return job;
  }

  // ----- 1. setup -----
  const num = (get: () => number, set: (v: number) => void, min: number, max: number, step = '0.5') => {
    const i = h('input', { type: 'number', min: String(min), max: String(max), step, value: String(get()) }) as HTMLInputElement;
    i.addEventListener('change', () => {
      const v = Number(i.value);
      if (isFinite(v) && v >= min && v <= max) set(v);
      i.value = String(get());
    });
    return i;
  };
  const dirSel = h('select', {}, ...DIRS.map((d, i) => h('option', { value: String(i), selected: d === dirOf(st) }, d.label()))) as HTMLSelectElement;
  dirSel.addEventListener('change', () => {
    const d = DIRS[Number(dirSel.value)];
    st.axis = d.axis;
    st.dir = d.dir;
    if (box) st.length = Math.floor(maxLength(box, st, bed));
    lenIn.value = String(st.length);
    reset();
    replan();
  });
  const lenIn = num(() => st.length, (v) => ((st.length = v), reset(), replan()), 1, 10000, '1');
  lenIn.classList.add('pt-len');
  const maxBtn = h('button', { class: 'btn small', title: t('So lang wie möglich: vom Anfang des Designs bis zum Ende der Arbeitsfläche') }, t('Größte')) as HTMLButtonElement;
  maxBtn.addEventListener('click', () => {
    if (!box) return;
    st.length = Math.floor(maxLength(box, st, bed));
    lenIn.value = String(st.length);
    reset();
    replan();
  });
  const marksChk = check(st.marks, (v) => ((st.marks = v), reset(), replan()), t('Passerkreuze lasern und vor jedem weiteren Abschnitt einmessen'));
  const layerSel = h('select', {}) as HTMLSelectElement;
  const fillLayers = () => {
    layerSel.textContent = '';
    const used = new Set(ed.usedLayers());
    for (let i = 0; i < 30; i++) {
      const L = ed.layer(i);
      if (!used.has(i) && i !== st.markLayer && i > 9) continue;
      layerSel.append(h('option', { value: String(i), selected: i === st.markLayer }, `${layerLabel(i)} ${L.name}`.trim()));
    }
  };
  layerSel.addEventListener('change', () => ((st.markLayer = Number(layerSel.value)), reset(), replan()));
  const markForm = h('div', { class: 'form' },
    h('label', {}, t('Layer der Kreuze')), layerSel,
    h('label', {}, t('Größe (mm)')), num(() => st.markSize, (v) => ((st.markSize = v), reset(), replan()), 2, 30),
    h('label', {}, t('Abstand zur Abschnittskante (mm)')), num(() => st.markInset, (v) => ((st.markInset = v), reset(), replan()), 1, 100),
    h('label', {}, t('Abstand zum Design (mm)')), num(() => st.markGap, (v) => ((st.markGap = v), reset(), replan()), 0, 100),
  );
  const markNote = h('p', { class: 'note' });
  const planTxt = h('p', { class: 'pc-result' });
  const problems = h('div', {});
  const sketch = h('canvas', { class: 'pt-sketch', width: 360, height: 200 }) as HTMLCanvasElement;
  const fixBtn = h('button', { class: 'btn' }, t('Absolute Koordinaten verwenden')) as HTMLButtonElement;
  fixBtn.addEventListener('click', () => {
    setStartFrom('absolute');
    measure();
  });
  const blockTxt = h('p', { class: 'note error' });

  // ----- 2. sections -----
  const list = h('div', { class: 'pt-list' });

  // ----- 3. alignment -----
  const canMove = () => machine.connected && !machine.running;
  const dotOn = () => {
    if (dot && canMove()) pointerGCode(device, true, st.power).forEach((l) => machine.send(l));
  };
  const dotBtn = h('button', { class: 'btn', title: t('Laser mit sehr kleiner Leistung einschalten, um die Mitte eines Kreuzes zu treffen') }, t('Laserpunkt an')) as HTMLButtonElement;
  const setDot = async (on: boolean) => {
    if (on && !canMove()) return say(t('Nicht verbunden.'), true);
    if (on && !await confirmAsync(t('Der Laser wird mit {p} % im Stand eingeschaltet, um die Marke zu treffen. Schutzbrille tragen und nicht in den Strahl sehen. Auf Papier kann schon dabei ein Punkt entstehen.', { p: dec(String(st.power)) }), { focus: 'cancel' })) return;
    if (on && !canMove()) return say(t('Nicht verbunden.'), true);
    dot = on;
    if (machine.connected) pointerGCode(device, on, st.power).forEach((l) => machine.send(l));
    dotBtn.classList.toggle('primary', dot);
    dotBtn.textContent = dot ? t('Laserpunkt aus') : t('Laserpunkt an');
  };
  dotBtn.addEventListener('click', () => setDot(!dot));
  const powerIn = num(() => st.power, (v) => ((st.power = v), dotOn()), 0.1, 10);
  const jog = (dx: number, dy: number) => {
    if (!canMove()) return say(t('Nicht verbunden.'), true);
    jogLines(device, dx * st.step, dy * st.step, 1500).forEach((l) => machine.send(l));
    dotOn();
  };
  const pad = h('div', { class: 'jog' });
  for (const [dx, dy, label] of [[-1, 1, '↖'], [0, 1, '↑'], [1, 1, '↗'], [-1, 0, '←'], [0, 0, ''], [1, 0, '→'], [-1, -1, '↙'], [0, -1, '↓'], [1, -1, '↘']] as [number, number, string][])
    pad.append(label ? h('button', { class: 'btn', onclick: () => jog(dx, dy) }, label) : h('span'));
  const stepSel = h('select', { onchange: (e: Event) => (st.step = Number((e.target as HTMLSelectElement).value)) },
    ...[0.1, 0.5, 1, 5, 10, 50].map((v) => h('option', { value: String(v), selected: v === st.step }, `${dec(String(v))} mm`)),
  );
  const posTxt = h('span', { class: 'muted' }, t('Nicht verbunden'));
  const goTo = (p: Pt) => {
    if (!canMove()) return say(t('Nicht verbunden.'), true);
    const m = designToMachine(p, bed.h);
    moveLines(device, `X${m.x.toFixed(3)} Y${m.y.toFixed(3)}`).forEach((l) => machine.send(l));
    dotOn();
  };
  const here = (): Pt | null => {
    const w = machine.status.wpos;
    return machine.connected && w ? machineToDesign(w[0], w[1], bed.h) : null;
  };
  // ----- camera: crop around the cross, a click sets its centre -----
  const views = cameraViews(ed);
  const camBox = h('div', { class: 'pc-cam', hidden: true });
  const camCv = h('canvas', { class: 'pc-cam-canvas', width: 320, height: 320, title: t('Mitte des Kreuzes anklicken') }) as HTMLCanvasElement;
  const camTitle = h('div', { class: 'muted' });
  camBox.append(camTitle, camCv, h('div', { class: 'conn-row' },
    h('button', { class: 'btn small', onclick: () => views[0]?.refresh() && camShow() }, t('Neues Kamerabild')),
    h('button', { class: 'btn small', onclick: () => ((camFor = -1), (camBox.hidden = true)) }, t('Schließen')),
  ));
  /** Index of the cross shown in the camera crop (-1 = none) */
  let camFor = -1;
  const CAM_MM = 30;
  let camC: Pt = { x: 0, y: 0 };
  const camShow = () => {
    const e = expected()[camFor];
    const img = views[0]?.image;
    if (!e || !img) return;
    camC = measured.get(camFor) ?? e;
    camTitle.textContent = t('Passerkreuz {n}: Mitte anklicken', { n: camFor + 1 });
    const ctx = camCv.getContext('2d')!;
    const kx = img.width / bed.w,
      ky = img.height / bed.h;
    ctx.fillStyle = '#222';
    ctx.fillRect(0, 0, camCv.width, camCv.height);
    ctx.drawImage(img, (camC.x - CAM_MM / 2) * kx, (camC.y - CAM_MM / 2) * ky, CAM_MM * kx, CAM_MM * ky, 0, 0, camCv.width, camCv.height);
    const m = measured.get(camFor);
    if (m) {
      const px = ((m.x - camC.x + CAM_MM / 2) / CAM_MM) * camCv.width,
        py = ((m.y - camC.y + CAM_MM / 2) / CAM_MM) * camCv.height;
      ctx.strokeStyle = '#ff7a00';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px - 10, py);
      ctx.lineTo(px + 10, py);
      ctx.moveTo(px, py - 10);
      ctx.lineTo(px, py + 10);
      ctx.stroke();
    }
    camBox.hidden = false;
  };
  camCv.addEventListener('click', (ev) => {
    if (camFor < 0) return;
    const r = camCv.getBoundingClientRect();
    measured.set(camFor, { x: camC.x - CAM_MM / 2 + ((ev.clientX - r.left) / r.width) * CAM_MM, y: camC.y - CAM_MM / 2 + ((ev.clientY - r.top) / r.height) * CAM_MM });
    renderAlign();
    camShow();
  });

  const alignBox = h('div', { class: 'pt-align' });
  const markTable = h('div', { class: 'pc-table' });
  const fitTxt = h('p', { class: 'pc-result' });
  const moveRow = h('div', { class: 'move-row' }, pad,
    h('div', { class: 'form move-form' }, h('label', {}, t('Schritt')), stepSel, h('label', {}, t('Leistung (%)')), powerIn),
    h('div', { class: 'pc-dot' }, dotBtn, posTxt),
  );

  const expected = (): Pt[] => (plan && cur > 0 ? expectedMarks(plan, st, cur - 1, corr[cur - 1] ?? IDENT, bed) : []);

  function updateFit() {
    const ex = expected();
    const pairs = ex.map((e, i) => ({ e, m: measured.get(i) })).filter((p): p is { e: Pt; m: Pt } => !!p.m);
    fit = null;
    if (pairs.length === 1) {
      // One cross: only the offset can be corrected
      const d = { x: pairs[0].m.x - pairs[0].e.x, y: pairs[0].m.y - pairs[0].e.y };
      fit = { m: [1, 0, 0, 1, d.x, d.y], rms: 0, max: 0, errs: [0], scale: 1, angle: 0, distRatio: null };
    } else if (pairs.length >= 2) fit = fitTransform(pairs.map((p) => p.e), pairs.map((p) => p.m), 'rigid');
    if (!ex.length) fitTxt.textContent = '';
    else if (!pairs.length) fitTxt.textContent = tn('Noch {n} Kreuz einmessen (oder ohne Korrektur weitermachen).', 'Noch {n} Kreuze einmessen (oder ohne Korrektur weitermachen).', ex.length);
    else if (!fit) fitTxt.textContent = t('Die gemessenen Kreuze liegen zu nah beieinander.');
    else {
      // Offset of the first cross (design y points down, the machine's y up)
      const c = ex[0];
      const moved = { x: fit.m[0] * c.x + fit.m[2] * c.y + fit.m[4] - c.x, y: fit.m[1] * c.x + fit.m[3] * c.y + fit.m[5] - c.y };
      fitTxt.textContent = [
        t('Versatz X {x} mm, Y {y} mm', { x: f2(moved.x), y: f2(-moved.y) }),
        t('Drehung {a}°', { a: dec(fit.angle.toFixed(2)) }),
        ...(pairs.length >= 2 ? [t('Restfehler {e} mm', { e: f2(fit.max) })] : [t('Mit einem Kreuz nur Versatz, keine Drehung.')]),
      ].join(' · ');
    }
    fitTxt.classList.toggle('error', !!fit && (fit.max > 1 || Math.abs(fit.angle) > 5));
  }

  function renderAlign() {
    alignBox.textContent = '';
    if (!plan || cur === 0 || cur >= plan.n) return;
    const d = dirOf(st);
    alignBox.append(
      h('h4', {}, t('Vor Abschnitt {n}', { n: cur + 1 })),
      h('p', { class: 'note' }, t('Material um genau {l} mm {dir} schieben und wieder gerade an die Führung legen.', { l: f1(plan.length), dir: d.push() })),
    );
    const ex = expected();
    if (!ex.length) {
      alignBox.append(h('p', { class: 'note' }, t('Ohne Passerkreuze hängt die Genauigkeit allein vom Weiterschieben ab (Anschlag oder Maßband).')));
      return;
    }
    alignBox.append(h('p', { class: 'note' }, views.length
      ? t('Dann die Mitte jedes Passerkreuzes mit dem Laserpunkt anfahren und übernehmen oder im Kamerabild anklicken. KizamuBeam gleicht Versatz und Drehung des nächsten Abschnitts aus.')
      : t('Dann die Mitte jedes Passerkreuzes mit dem Laserpunkt anfahren und übernehmen. KizamuBeam gleicht Versatz und Drehung des nächsten Abschnitts aus.')));
    markTable.textContent = '';
    markTable.append(h('span', { class: 'pc-h' }, t('Kreuz')), h('span', { class: 'pc-h' }, t('Erwartet (X / Y)')), h('span', { class: 'pc-h' }, t('Gemessen (X / Y)')), h('span'));
    ex.forEach((e, i) => {
      const em = designToMachine(e, bed.h);
      const m = measured.get(i);
      const mm = m ? designToMachine(m, bed.h) : null;
      markTable.append(
        h('span', {}, String(i + 1)),
        h('span', {}, `${f2(em.x)} / ${f2(em.y)}`),
        h('span', { class: mm ? '' : 'muted' }, mm ? `${f2(mm.x)} / ${f2(mm.y)}  (Δ ${f2(Math.hypot(m!.x - e.x, m!.y - e.y))})` : '–'),
        h('span', { class: 'pc-btns' },
          h('button', { class: 'btn small', title: t('Laser dorthin fahren, wo das Kreuz nach dem Weiterschieben liegen sollte'), onclick: () => goTo(measured.get(i) ?? e) }, t('Hinfahren')),
          h('button', { class: 'btn small', title: t('Aktuelle Laserposition als Mitte dieses Kreuzes übernehmen'), onclick: () => {
            const p = here();
            if (!p) return say(t('Die Laserposition ist nicht bekannt. Laser verbinden.'), true);
            measured.set(i, p);
            renderAlign();
          } }, t('Übernehmen')),
          views.length ? h('button', { class: 'btn small', title: t('Kreuz im Kamerabild anklicken'), onclick: () => ((camFor = i), camShow()) }, t('Kamera')) : null,
          m ? h('button', { class: 'btn small', title: t('Messung verwerfen'), onclick: () => (measured.delete(i), renderAlign()) }, '×') : null,
        ),
      );
    });
    updateFit();
    alignBox.append(moveRow, markTable, camBox, fitTxt);
    if (camFor >= 0 && !camBox.hidden) camShow();
  }

  function drawSketch() {
    const ctx = sketch.getContext('2d')!;
    const W = sketch.width,
      H = sketch.height;
    ctx.clearRect(0, 0, W, H);
    if (!box || !plan) return;
    const x0 = Math.min(0, box.x),
      y0 = Math.min(0, box.y),
      x1 = Math.max(bed.w, box.x + box.w),
      y1 = Math.max(bed.h, box.y + box.h);
    const k = Math.min((W - 10) / (x1 - x0), (H - 10) / (y1 - y0));
    const X = (x: number) => 5 + (x - x0) * k,
      Y = (y: number) => 5 + (y - y0) * k;
    const css = getComputedStyle(sketch);
    const fg = css.color || '#888';
    ctx.lineWidth = 1;
    ctx.strokeStyle = fg;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(X(0), Y(0), bed.w * k, bed.h * k);
    ctx.setLineDash([]);
    for (let s = 0; s < plan.n; s++) {
      let [lo, hi] = sectionRange(plan, s);
      lo = Math.max(lo, plan.b0);
      hi = Math.min(hi, plan.b1);
      const r = plan.axis === 'x' ? [lo, box.y, hi - lo, box.h] : [box.x, lo, box.w, hi - lo];
      ctx.fillStyle = done.has(s) ? 'rgba(80,160,80,0.35)' : s === cur ? 'rgba(255,122,0,0.35)' : 'rgba(128,128,128,0.2)';
      ctx.fillRect(X(r[0]), Y(r[1]), r[2] * k, r[3] * k);
      ctx.strokeStyle = fg;
      ctx.strokeRect(X(r[0]), Y(r[1]), r[2] * k, r[3] * k);
      ctx.fillStyle = fg;
      ctx.font = '11px sans-serif';
      ctx.fillText(String(s + 1), X(r[0]) + 3, Y(r[1]) + 12);
      for (const m of markCenters(plan, st, s, bed)) {
        ctx.beginPath();
        ctx.moveTo(X(m.x) - 3, Y(m.y));
        ctx.lineTo(X(m.x) + 3, Y(m.y));
        ctx.moveTo(X(m.x), Y(m.y) - 3);
        ctx.lineTo(X(m.x), Y(m.y) + 3);
        ctx.stroke();
      }
    }
  }

  function renderList() {
    list.textContent = '';
    if (!plan || plan.problems.length) return;
    for (let s = 0; s < plan.n; s++) {
      const state = done.has(s) ? t('gestartet') : s === cur ? t('als Nächstes') : '';
      const can = s === cur && !busy;
      const frame = h('button', { class: 'btn small', disabled: !can, title: t('Rechteck um diesen Abschnitt abfahren') }, t('Rahmen')) as HTMLButtonElement;
      const contour = h('button', { class: 'btn small', disabled: !can, title: t('Umriss dieses Abschnitts abfahren') }, t('Kontur')) as HTMLButtonElement;
      const start = h('button', { class: 'btn small primary', disabled: !can }, t('Starten')) as HTMLButtonElement;
      frame.addEventListener('click', () => run(s, 'frame'));
      contour.addEventListener('click', () => run(s, 'contour'));
      start.addEventListener('click', () => run(s, 'start'));
      const redo = done.has(s) && s === cur - 1 ? h('button', { class: 'btn small', title: t('Zu diesem Abschnitt zurückgehen, z. B. nach einem Abbruch') }, t('Zurück')) as HTMLButtonElement : null;
      redo?.addEventListener('click', () => {
        cur = s;
        done.delete(s);
        measured.clear();
        render();
      });
      list.append(h('div', { class: 'conn-row' }, h('strong', {}, t('Abschnitt {n}', { n: s + 1 })), frame, contour, start, redo, h('span', { class: 'muted' }, state)));
    }
  }

  async function run(k: number, what: 'frame' | 'contour' | 'start') {
    if (busy || !plan) return;
    busy = true;
    renderList();
    try {
      if (k > 0 && what === 'start' && expected().length && !fit && !await confirmAsync(t('Die Passerkreuze sind nicht eingemessen. Abschnitt {n} ohne Korrektur starten?', { n: k + 1 }), { focus: 'cancel' })) return;
      if (k > 0) corr[k] = fit ? fit.m : (corr[k - 1] ?? IDENT);
      const job = await jobFor(k);
      if (!job) return;
      if (what !== 'start') {
        await framePreparedJob(ed, job, what === 'contour');
        return;
      }
      if (k === 0 && !(await checkDesignBeforeRun(ed))) return;
      if (dot) await setDot(false);
      const name = t('{name} Abschnitt {n} von {total}', { name: 'KizamuBeam', n: k + 1, total: plan.n });
      if (!(await startPreparedJob(ed, job, name))) return;
      done.add(k);
      cur = k + 1;
      camFor = -1;
      camBox.hidden = true;
      measured.clear();
      fit = null;
      if (cur >= plan.n) {
        ed.afterJob();
        say(t('Letzter Abschnitt gestartet.'));
      } else say(t('Abschnitt {n} gestartet. Wenn er fertig ist, das Material weiterschieben.', { n: k + 1 }));
    } catch (e) {
      say((e as Error).message, true);
    } finally {
      busy = false;
      render();
    }
  }

  function reset() {
    camFor = -1;
    camBox.hidden = true;
    cur = 0;
    done.clear();
    corr.length = 0;
    measured.clear();
    fit = null;
  }

  function render() {
    lenIn.value = String(st.length);
    const why = blocker();
    blockTxt.textContent = why ?? '';
    blockTxt.hidden = !why;
    fixBtn.hidden = !why || rotaryOn(device);
    markForm.hidden = !st.marks;
    fillLayers();
    problems.textContent = '';
    markNote.textContent = '';
    if (!why && !box) planTxt.textContent = t('Kein Design zum Lasern auf dieser Seite.');
    else if (plan && box) {
      const along = plan.b1 - plan.b0;
      planTxt.textContent =
        tn('Design {len} mm lang: {n} Abschnitt.', 'Design {len} mm lang: {n} Abschnitte.', plan.n, { len: f1(along) }) +
        (plan.n > 1 ? ' ' + t('Nach jedem Abschnitt das Material um {l} mm {dir} schieben.', { l: f1(plan.length), dir: dirOf(st).push() }) : '');
      for (const p of plan.problems) problems.append(h('p', { class: 'note error' }, problemText(p)));
      if (st.marks && plan.n > 1) {
        const L = ed.layer(st.markLayer);
        const notes: string[] = [];
        if (!isCutLayer(L)) notes.push(t('Der Layer der Kreuze schneidet keine Linien: Kreuze werden nur auf einem Linien-Layer gelasert.'));
        else if (!L.output) notes.push(t('Der Layer der Kreuze hat keine Ausgabe.'));
        else notes.push(t('Die Kreuze werden mit den Einstellungen dieses Layers gelasert ({p} %, {s} mm/min). Wenig Leistung wählen, damit sie nur markieren.', { p: dec(String(L.power)), s: dec(String(L.speed)) }));
        if (marksInDesign(plan, st, bed)) notes.push(t('Neben dem Design ist kein Platz: Die Kreuze liegen im Motiv.'));
        markNote.textContent = notes.join(' ');
        markNote.classList.toggle('error', !isCutLayer(L) || !L.output);
      }
    } else planTxt.textContent = '';
    drawSketch();
    renderList();
    renderAlign();
  }

  const unwatch = machine.on((e) => {
    if (e.type === 'line') return;
    const p = here();
    posTxt.textContent = p ? t('Laser bei X {x}  Y {y}', { x: f2(designToMachine(p, bed.h).x), y: f2(designToMachine(p, bed.h).y) }) : t('Nicht verbunden');
  });

  const recalc = h('button', { class: 'btn small', title: t('Nach Änderungen am Design Abschnitte neu berechnen') }, t('Neu berechnen')) as HTMLButtonElement;
  recalc.addEventListener('click', () => {
    reset();
    measure();
  });

  const dlg = h(
    'dialog',
    { class: 'offset-dialog pc-dialog pt-dialog' },
    h('h3', {}, t('Durchschubmodus')),
    h('p', { class: 'note' }, t('Werkstücke lasern, die länger als die Arbeitsfläche sind: Das Design wird in Abschnitte geteilt, die nacheinander an derselben Stelle gelasert werden. Dazwischen schiebst du das Material durch die Durchschuböffnung weiter.')),
    blockTxt,
    fixBtn,
    h('h4', {}, t('1. Abschnitte')),
    h('div', { class: 'form' },
      h('label', {}, t('Reihenfolge')), dirSel,
      h('label', {}, t('Abschnittslänge (mm)')), h('div', { class: 'conn-row' }, lenIn, maxBtn),
    ),
    h('p', { class: 'note' }, t('Den Anfang des Designs dorthin legen, wo das Material auf der Arbeitsfläche beginnt. Linien und Füllungen werden genau an den Abschnittsgrenzen geteilt, nichts wird doppelt gelasert.')),
    marksChk,
    markForm,
    markNote,
    h('div', { class: 'conn-row' }, planTxt, recalc),
    problems,
    sketch,
    h('h4', {}, t('2. Lasern')),
    list,
    alignBox,
    info,
    h('div', { class: 'dialog-buttons' }, h('button', { class: 'btn', onclick: () => dlg.close() }, t('Schließen'))),
  );
  dlg.addEventListener('close', () => {
    if (dot && machine.connected) pointerGCode(device, false, 0).forEach((l) => machine.send(l));
    unwatch();
    save(st);
    dlg.remove();
  });
  dlg.addEventListener('keydown', (e) => e.stopPropagation());
  document.body.append(dlg);
  dlg.showModal();
  measure();
}

