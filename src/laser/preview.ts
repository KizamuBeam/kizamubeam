// Preview window: simulation, playback, energy.
import { DEFAULT_TARGET, MAX_MARKERS, MAX_TARGET, MIN_TARGET, type PlaybackSettings, advancePlayback, analyzePlayback, computeFactors } from '../previewPlayback';
import { type Editor } from '../editor';
import { dec, locale, t, tn } from '../i18n';
import { drawPlannedStarts, drawPreviewHead, previewX, previewY } from '../previewRender';
import { electricityTariffText, energyDraft, estimateEnergy, parseEnergyNumber } from '../energy';
import { energyPreview } from '../energyUi';
import { estimate, formatDuration, rotaryOn } from '../gcode';
import { h, setIcon } from '../dom';
import { machine } from '../machine';
import { previewSplitter } from '../previewLayout';
import { type JobSource, makeJob, nothingToDo, runBlocker, saveGCode, startJobAt } from './job';
import { device } from './state';
import { learnEvent } from '../learnEvents';

// ---------- Vorschau ----------

export async function openPreview(ed: Editor, src?: JobSource) {
  learnEvent('preview');
  const job = await makeJob(ed, true, src);
  if (nothingToDo(job)) return;
  const est = estimate(job.moves, device);
  const mv = job.moves;
  // JobSource (z. B. Materialtest) bringt ein eigenes Bett mit: Einpassen und Zeichnen nutzen dessen
  // Maße, nicht die der Arbeitsfläche — sonst läge die Bahn neben dem gezeichneten Bett.
  const bed = (src?.doc ?? ed.doc).bed;
  const cv = h('canvas', { class: 'preview-canvas' }) as HTMLCanvasElement;
  const acc = document.createElement('canvas');
  const slider = h('input', { type: 'range', min: '0', max: '1000', value: '1000', step: '1' }) as HTMLInputElement;
  const timeTxt = h('span', { class: 'preview-time' });
  const playBtn = h('button', { class: 'btn', title: t('Abspielen') }, h('span', { icon: 'play' }));
  const hereBtn = h('button', {
    class: 'btn',
    title: t('Den Job ab der Stelle des Schiebereglers lasern, z. B. nach einem Abbruch'),
    onclick: async () => {
      setPlaying(false);
      const i = indexAt(time);
      const t0 = i ? est.t[i - 1] : 0,
        t1 = i < mv.n ? est.t[i] : t0;
      const frac = t1 > t0 ? (time - t0) / (t1 - t0) : 0;
      if (await startJobAt(ed, mv, i, frac, src)) dlg.close();
    },
  }, t('Hier starten')) as HTMLButtonElement;
  const updateHere = () => {
    const why = runBlocker();
    hereBtn.disabled = !!why;
    hereBtn.title = why ?? t('Den Job ab der Stelle des Schiebereglers lasern, z. B. nach einem Abbruch');
  };
  const offMachine = machine.on(updateHere);
  const speedSelect = (value: number) => {
    const sel = h('select', { title: t('Abspielgeschwindigkeit') },
      ...[1, 2, 5, 10, 20, 50, 100, 200, 400, 1000].map((v) => h('option', { value: String(v), selected: v === value }, `${v}×`)),
    ) as HTMLSelectElement;
    sel.value = String(value);
    return sel;
  };
  const engraveSel = speedSelect(50);
  engraveSel.classList.add('preview-engrave');
  const cutSel = speedSelect(10);
  cutSel.classList.add('preview-cut');
  const pauseChk = h('input', { type: 'checkbox' }) as HTMLInputElement;
  pauseChk.classList.add('preview-pause');
  const smoothChk = h('input', { type: 'checkbox' }) as HTMLInputElement;
  smoothChk.classList.add('preview-smooth');
  const targetInp = h('input', { type: 'number', min: String(MIN_TARGET), max: String(MAX_TARGET), step: '1', value: String(DEFAULT_TARGET), class: 'preview-target', 'aria-describedby': 'preview-target-error' }) as HTMLInputElement;
  const targetErr = h('span', { class: 'preview-error', id: 'preview-target-error', role: 'status', hidden: true }, t('Ziel muss zwischen 1 und 600 Sekunden liegen.'));
  const factorTxt = h('span', { class: 'preview-factors' });
  const status = h('span', { class: 'preview-status', role: 'status' });
  const layerOf = (i: number) => (src ? src.layer(i) : ed.layer(i));
  const layerColor = (i: number) => (src ? src.color(i) : ed.layerDrawColor(i));
  const pct = (v: number) => `${(v * 100).toLocaleString(locale, { maximumFractionDigits: 1 })} %`;
  const readPlayback = (): PlaybackSettings => ({
    engrave: Number(engraveSel.value),
    cut: Number(cutSel.value),
    smooth: smoothChk.checked,
    target: Number(targetInp.value),
  });
  let analysis = analyzePlayback(mv, est, readPlayback());
  const stat = (k: string, v: string) => [h('dt', {}, k), h('dd', {}, v)];
  const subLabel = (layer: number, sub: number) => {
    const L = layerOf(layer);
    if (sub === -2) return `${L.name} – ${t('Bildschnitt')}`;
    if (sub < 0) return L.name;
    const custom = L.sub?.[sub]?.name?.trim();
    return `${L.name} – ${custom || t('Sublayer {n}', { n: sub + 1 })}`;
  };
  const layerRows = analysis.layerTimes.map((lt) => {
    const swatch = h('span', { class: 'preview-layer-swatch' });
    swatch.style.background = layerColor(lt.layer);
    return h('div', { class: `preview-layer${lt.sub >= 0 ? ' sub' : ''}${lt.sub === -2 ? ' cut' : ''}` },
      swatch,
      h('span', { class: 'preview-layer-name' }, subLabel(lt.layer, lt.sub)),
      h('span', { class: 'preview-layer-time' }, formatDuration(lt.seconds)),
      h('span', { class: 'preview-layer-share' }, pct(lt.share)),
    );
  });
  const breakdown = h('details', { class: 'preview-breakdown' },
    h('summary', {}, t('Zeit je Layer und Prozessart')),
    h('div', { class: 'preview-layer-list' }, ...layerRows),
    h('dl', { class: 'preview-stats preview-process-times' },
      ...stat(t('Gravieren'), formatDuration(analysis.processTimes.engrave)),
      ...stat(t('Schneiden'), formatDuration(analysis.processTimes.cut)),
      ...stat(t('Laserlose Fahrzeit'), formatDuration(analysis.processTimes.travel)),
    ),
  ) as HTMLDetailsElement;
  breakdown.open = true;
  const jumpTo = (m: (typeof analysis.markers)[number]) => {
    setPlaying(false);
    status.textContent = '';
    time = m.time;
    render();
  };
  const markers = h('div', { class: 'preview-markers' });
  // Bei sehr vielen Layern liegen 24-px-Ziele übereinander; dann führt eine einzelne Auswahl zum Layer.
  const dense = analysis.markers.length > MAX_MARKERS;
  for (const m of analysis.markers) {
    const name = subLabel(m.layer, m.sub);
    const change = m.change ? `, ${t('Prozesswechsel')}` : '';
    if (dense) {
      const tick = h('span', { class: `preview-marker static${m.change ? ' change' : ''}`, 'aria-hidden': 'true' });
      tick.style.left = `${est.total ? (m.time / est.total) * 100 : 0}%`;
      markers.append(tick);
      continue;
    }
    const marker = h('button', {
      type: 'button',
      class: `preview-marker${m.change ? ' change' : ''}`,
      title: `${name}${change}`,
      'aria-label': t('Zu Layer „{name}“ springen', { name }) + change,
    }) as HTMLButtonElement;
    marker.style.left = `${est.total ? (m.time / est.total) * 100 : 0}%`;
    marker.addEventListener('click', () => jumpTo(m));
    markers.append(marker);
  }
  const layerJump = dense
    ? (h('select', { class: 'preview-layer-jump', 'aria-label': t('Zu Layer springen') },
        h('option', { value: '', selected: true, disabled: true }, t('Zu Layer springen')),
        ...analysis.markers.map((m, i) => h('option', { value: String(i) }, `${subLabel(m.layer, m.sub)} · ${formatDuration(m.time)}${m.change ? `, ${t('Prozesswechsel')}` : ''}`)),
      ) as HTMLSelectElement)
    : null;
  layerJump?.addEventListener('change', () => {
    const m = analysis.markers[Number(layerJump.value)];
    if (m) jumpTo(m);
  });
  const timeline = h('div', { class: 'preview-timeline' }, markers, slider);
  const syncFactors = () => {
    analysis.factors = computeFactors(analysis.processTimes, readPlayback());
    factorTxt.textContent = t('Faktor Gravieren {engrave}×, Schneiden {cut}×', {
      engrave: Number(analysis.factors.engrave.toFixed(1)).toLocaleString(locale),
      cut: Number(analysis.factors.cut.toFixed(1)).toLocaleString(locale),
    });
    factorTxt.hidden = !smoothChk.checked;
  };
  const validTarget = () => {
    const v = Number(targetInp.value);
    return Number.isFinite(v) && v >= MIN_TARGET && v <= MAX_TARGET;
  };
  const validateTarget = () => {
    const ok = validTarget();
    targetInp.setAttribute('aria-invalid', ok ? 'false' : 'true');
    targetErr.hidden = ok;
    if (ok) syncFactors();
  };
  const syncMode = () => {
    const smooth = smoothChk.checked;
    engraveSel.disabled = smooth;
    cutSel.disabled = smooth;
    targetInp.disabled = !smooth;
    if (smooth) validateTarget();
    else {
      targetInp.setAttribute('aria-invalid', 'false');
      targetErr.hidden = true;
      syncFactors();
    }
  };
  engraveSel.addEventListener('change', syncFactors);
  cutSel.addEventListener('change', syncFactors);
  smoothChk.addEventListener('change', syncMode);
  targetInp.addEventListener('input', validateTarget);
  syncMode();
  const rapidChk = h('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
  const shadeChk = h('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
  const b = job.bounds!;
  const info = h('dl', { class: 'preview-stats' },
    ...stat(t('Geschätzte Dauer'), formatDuration(est.total)),
    ...stat(t('Laserweg'), `${dec((est.cutLength / 1000).toFixed(2))} m`),
    ...stat(t('Leerweg'), `${dec((est.rapidLength / 1000).toFixed(2))} m`),
    ...stat(t('Bereich'), `${dec((b.x1 - b.x0).toFixed(1))} × ${dec((b.y1 - b.y0).toFixed(1))} mm`),
    ...stat(t('Bewegungen'), mv.n.toLocaleString(locale)),
    ...(rotaryOn(device) ? stat(t('Drehachse'), t('Achse {axis}, Umfang {c} mm', { axis: device.rotary.axis, c: dec((Math.PI * device.rotary.objectDiam).toFixed(1)) })) : []),
    ...((job.dedup?.length
      ? stat(t('Doppelte Linien'), t('{len} mm zusammengefasst', { len: dec(job.dedup.reduce((s, d) => s + d.len, 0).toFixed(1)) }))
      : [])),
    ...(job.steps ? stat(t('Laser-Ablauf'), tn('Eigener Ablauf, {n} Schritt', 'Eigener Ablauf, {n} Schritte', job.steps.length)) : []),
  );
  const warn = h('div', { class: 'note' }, ...job.warnings.map((w) => h('div', {}, w)));
  const dlg = h('dialog', { class: 'preview-dialog', 'data-dialog-resize': 'true', 'data-dialog-min-width': '480', 'data-dialog-min-height': '360' },
    h('h3', {}, t('Vorschau')),
    h('div', { class: 'preview-main' },
      cv,
      h('div', { class: 'preview-side' },
        info,
        breakdown,
        energyPreview(estimateEnergy(mv, est, job.air, energyDraft(device.energy)), parseEnergyNumber(electricityTariffText())),
        h('label', { class: 'check' }, rapidChk, t('Leerwege zeigen')),
        h('label', { class: 'check' }, shadeChk, t('Nach Leistung schattieren')),
        warn,
        h('div', { class: 'note' }, t('Mausrad zoomt, Ziehen verschiebt, Doppelklick passt ein. Die Zeit ist eine Schätzung aus Eilgang und Beschleunigung in den Geräteeinstellungen.')),
        h('div', { class: 'dialog-buttons' },
          h('button', { class: 'btn', onclick: () => saveGCode(ed, src) }, device.fw === 'ruida' ? t('.rd speichern') : t('G-Code speichern')),
          h('button', { class: 'btn primary', onclick: () => dlg.close() }, t('Schließen')),
        ),
      ),
    ),
    h('div', { class: 'preview-bar' },
      playBtn,
      timeline,
      ...(layerJump ? [layerJump] : []),
      timeTxt,
      hereBtn,
      h('div', { class: 'preview-process' },
        h('label', {}, t('Gravieren'), engraveSel),
        h('label', {}, t('Schneiden'), cutSel),
        h('label', { class: 'check' }, pauseChk, t('Bei Prozesswechsel pausieren')),
        h('label', { class: 'check' }, smoothChk, t('Prozessarten angleichen')),
        h('label', {}, t('Ziel pro Prozessart (s)'), targetInp),
        factorTxt,
        targetErr,
      ),
      status,
    ),
  );
  const main = dlg.querySelector<HTMLElement>('.preview-main')!;
  const side = dlg.querySelector<HTMLElement>('.preview-side')!;
  main.insertBefore(previewSplitter(main, side, t('Breite der Vorschauinformationen')), side);
  document.body.append(dlg);
  dlg.addEventListener('keydown', (e) => e.stopPropagation());
  dlg.showModal();

  // Ansicht: mm → Pixel, y nach oben
  let view = { z: 1, ox: 0, oy: 0 };
  let W = 0,
    H = 0,
    dpr = 1;
  const fit = () => {
    const r = cv.getBoundingClientRect();
    dpr = window.devicePixelRatio || 1;
    W = Math.max(1, Math.round(r.width));
    H = Math.max(1, Math.round(r.height));
    cv.width = acc.width = W * dpr;
    cv.height = acc.height = H * dpr;
    const bx0 = Math.min(0, job.travel?.x0 ?? 0),
      by0 = Math.min(0, job.travel?.y0 ?? 0),
      bx1 = Math.max(bed.w, job.travel?.x1 ?? 0),
      by1 = Math.max(bed.h, job.travel?.y1 ?? 0);
    const z = Math.min((W - 30) / (bx1 - bx0), (H - 30) / (by1 - by0));
    view = { z, ox: (W - (bx1 - bx0) * z) / 2 - bx0 * z, oy: (H + (by1 - by0) * z) / 2 + by0 * z };
    accN = 0;
  };
  const sx = (x: number) => previewX(x, view);
  const sy = (y: number) => previewY(y, view);

  const dark = document.documentElement.dataset.theme === 'dark' || (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
  const css = getComputedStyle(document.documentElement);
  const bedColor = css.getPropertyValue('--surface').trim() || '#fff';
  const lineColor = css.getPropertyValue('--line').trim() || '#ccc';
  const colorOf = (layer: number) => (layer < 0 ? '#888' : src ? src.color(layer) : ed.layerDrawColor(layer));

  // Schattierung relativ zur höchsten Leistung des Layers, damit Graustufenbilder auch bei wenig Leistung lesbar sind
  const maxS = new Map<number, number>();
  for (let i = 0; i < mv.n; i++) if (mv.s[i] > (maxS.get(mv.layer[i]) ?? 0)) maxS.set(mv.layer[i], mv.s[i]);

  /** Bewegungen bis Index n (ausschließlich) in den Zwischenspeicher zeichnen, ab dem bereits gezeichneten Stand */
  let accN = 0;
  const drawUpTo = (n: number) => {
    const c = acc.getContext('2d')!;
    if (n < accN || accN === 0) {
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.fillStyle = dark ? '#15171b' : '#d9dce1';
      c.fillRect(0, 0, W, H);
      c.fillStyle = bedColor;
      c.fillRect(sx(0), sy(bed.h), bed.w * view.z, bed.h * view.z);
      c.strokeStyle = lineColor;
      c.lineWidth = 1;
      c.strokeRect(sx(0), sy(bed.h), bed.w * view.z, bed.h * view.z);
      accN = 0;
    }
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.lineWidth = Math.max(1, Math.min(3, view.z * 0.1));
    const batches = new Map<string, Path2D>();
    const rapids = new Path2D();
    let px = accN ? mv.x[accN - 1] : mv.x0,
      py = accN ? mv.y[accN - 1] : mv.y0;
    for (let i = accN; i < n; i++) {
      const x = mv.x[i],
        y = mv.y[i];
      if (mv.f[i] === 0 || mv.s[i] === 0) {
        if (mv.f[i] === 0 && rapidChk.checked) {
          rapids.moveTo(sx(px), sy(py));
          rapids.lineTo(sx(x), sy(y));
        }
      } else {
        const lvl = shadeChk.checked ? Math.max(1, Math.round((mv.s[i] / (maxS.get(mv.layer[i]) || 1)) * 16)) : 16;
        const key = `${mv.layer[i]}|${lvl}`;
        let p = batches.get(key);
        if (!p) batches.set(key, (p = new Path2D()));
        p.moveTo(sx(px), sy(py));
        p.lineTo(sx(x), sy(y));
      }
      px = x;
      py = y;
    }
    for (const [key, p] of batches) {
      const [layer, lvl] = key.split('|').map(Number);
      c.strokeStyle = colorOf(layer);
      c.globalAlpha = 0.1 + (0.9 * lvl) / 16;
      c.stroke(p);
    }
    c.globalAlpha = 1;
    if (rapidChk.checked) {
      c.strokeStyle = 'rgba(230,60,40,0.55)';
      c.lineWidth = 1;
      c.setLineDash([3, 3]);
      c.stroke(rapids);
      c.setLineDash([]);
    }
    // Zusammengefasste Doppel-Linien (Issue #221): gestrichelt orange über der Bahn
    if (job.dedup?.length) {
      c.strokeStyle = 'rgba(230,130,0,0.9)';
      c.lineWidth = Math.max(1.5, Math.min(3.5, view.z * 0.15));
      c.setLineDash([5, 3]);
      c.beginPath();
      for (const d of job.dedup)
        for (const l of d.lines) {
          if (l.length < 2) continue;
          c.moveTo(sx(l[0].x), sy(l[0].y));
          for (let k = 1; k < l.length; k++) c.lineTo(sx(l[k].x), sy(l[k].y));
        }
      c.stroke();
      c.setLineDash([]);
    }
    accN = n;
  };

  let time = est.total;
  const indexAt = (t: number) => {
    let lo = 0,
      hi = mv.n;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (est.t[m] < t) lo = m + 1;
      else hi = m;
    }
    return lo;
  };
  const render = () => {
    const i = indexAt(time);
    drawUpTo(Math.min(i, mv.n));
    const c = cv.getContext('2d')!;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.drawImage(acc, 0, 0);
    // Geplante Laserstartpunkte: nach der gespeicherten Bahn, unter dem beweglichen Kopf.
    if (ed.showStartPoints) drawPlannedStarts(c, mv, view, dpr, dark, ed.startPointColor);
    drawPreviewHead(c, mv, est, i, time, view, dpr, colorOf);
    timeTxt.textContent = `${formatDuration(time)} / ${formatDuration(est.total)}`;
    slider.value = String(est.total ? Math.round((time / est.total) * 1000) : 1000);
  };

  let playing = false,
    last = 0;
  const step = (now: number) => {
    if (!playing || !dlg.open) return;
    const next = advancePlayback(mv, est, analysis, time, (now - last) / 1000, pauseChk.checked);
    time = next.time;
    last = now;
    render();
    if (next.paused) {
      setPlaying(false);
      status.textContent = t('Bei Prozesswechsel pausiert');
      return;
    }
    if (time >= est.total) return setPlaying(false);
    requestAnimationFrame(step);
  };
  const setPlaying = (p: boolean) => {
    playing = p;
    setIcon(playBtn, p ? 'pause' : 'play');
    if (p) {
      status.textContent = '';
      if (time >= est.total) time = 0;
      last = performance.now();
      requestAnimationFrame(step);
    }
  };
  playBtn.addEventListener('click', () => setPlaying(!playing));
  slider.addEventListener('input', () => {
    status.textContent = '';
    time = (Number(slider.value) / 1000) * est.total;
    render();
  });
  const redrawAll = () => ((accN = 0), render());
  rapidChk.addEventListener('change', redrawAll);
  shadeChk.addEventListener('change', redrawAll);
  // Einstellungs-Umschalter für Laserstartpunkte: offene Vorschau sofort neu malen (auch pausiert),
  // nicht erst beim nächsten Abspiel-Tick. Nur Anzeige-Änderungen lösen aus.
  const repaintStarts = (what: string) => {
    if (what === 'view' && dlg.open) render();
  };
  ed.on(repaintStarts);

  // Zoomen und Verschieben
  cv.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = cv.getBoundingClientRect();
    const mx = e.clientX - r.left,
      my = e.clientY - r.top;
    const k = e.deltaY < 0 ? 1.25 : 0.8;
    view.ox = mx - (mx - view.ox) * k;
    view.oy = my - (my - view.oy) * k;
    view.z *= k;
    redrawAll();
  }, { passive: false });
  let drag: { x: number; y: number } | null = null;
  cv.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY };
    cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove', (e) => {
    if (!drag) return;
    view.ox += e.clientX - drag.x;
    view.oy += e.clientY - drag.y;
    drag = { x: e.clientX, y: e.clientY };
    redrawAll();
  });
  cv.addEventListener('pointerup', () => (drag = null));
  cv.addEventListener('dblclick', () => (fit(), render()));
  const ro = new ResizeObserver(() => (fit(), render()));
  ro.observe(cv);
  updateHere();
  dlg.addEventListener('close', () => {
    playing = false;
    offMachine();
    ed.off(repaintStarts);
    ro.disconnect();
    dlg.remove();
  });
}
