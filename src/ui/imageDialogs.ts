// Image dialogs: adjust image and trace image.
import { h } from '../dom';
import { Editor } from '../editor';
import { ImageAdjust, ImageShape, Obj, SubPath, layerLabel } from '../model';
import { ZOOM_STEP, type ZoomView, clampPan, imageOrigin, panBy, resetZoomView, zoomAtCursor, zoomPercent } from '../previewZoom';
import { assetImage, displayCanvas, onImageReady } from '../images';
import { confirmAsync } from '../confirmDialog';
import { dec, t, tn } from '../i18n';
import { deletePreset, loadPresets, presetOutput, savePreset } from '../imagePresets';
import { liveLayerRaster, imageLayerFields } from '../imageLayerFields';
import { setAdjustOpener } from '../layerdialog';

// ---------- Bild anpassen ----------

/** Schieberegler mit Zahlenanzeige */
export function slider(label: string, min: number, max: number, step: number, value: number, onInput: (v: number) => void) {
  const out = h('span', { class: 'slider-val' }, fmtNum(value));
  const inp = h('input', { type: 'range', min, max, step, value: String(value) }) as HTMLInputElement;
  inp.addEventListener('input', () => {
    out.textContent = fmtNum(+inp.value);
    onInput(+inp.value);
  });
  const set = (v: number) => {
    inp.value = String(v);
    out.textContent = fmtNum(v);
  };
  return { el: [h('label', {}, label), h('span', { class: 'slider' }, inp, out)], set };
}
export const fmtNum = (v: number) => dec(String(Math.round(v * 100) / 100));

function targetImages(ed: Editor, layer?: number): Obj[] {
  const sel = ed.selImages();
  if (sel.length) return sel;
  if (layer === undefined) return [];
  return ed.doc.objs.filter((o) => o.shape.kind === 'image' && o.layer === layer);
}

setAdjustOpener((ed, layer) => openAdjustDialog(ed, layer));

export function openAdjustDialog(ed: Editor, layer?: number) {
  const targets = targetImages(ed, layer);
  if (!targets.length) {
    ed.hint = t('Erst ein Bild auswählen.');
    ed.emit('tool');
    return;
  }
  const first = targets[0];
  const shape = () => first.shape as ImageShape;
  const li = first.layer;
  const origAdj = targets.map((o) => ({ ...(o.shape as ImageShape).adjust }));
  const origLayer = { ...ed.imgLayer(li) };
  const rasterOf = () => { const L = ed.layer(li); return { interval: L.interval, bidirectional: L.bidirectional, overscan: L.overscan }; };
  const origRaster = rasterOf();
  const adj: ImageAdjust = { ...shape().adjust };

  const view = h('canvas', { class: 'adjust-preview', width: 420, height: 300 }) as HTMLCanvasElement;
  let showOrig = false,
    oneToOne = false;
  let zoom: ZoomView = resetZoomView();
  let panning: { x: number; y: number; ox: number; oy: number } | null = null;
  const comparisonMode = () => oneToOne || showOrig;
  let srcW = 1, srcH = 1;
  const viewSize = () => ({ w: view.clientWidth || 420, h: view.clientHeight || 300 });
  const zoomLabel = h('span', { class: 'slider-val', role: 'status', 'aria-live': 'polite', title: t('Zoomfaktor') }, '100 %');
  const syncZoomLabel = () => {
    zoomLabel.textContent = showOrig ? '100 %' : oneToOne ? '1:1' : `${zoomPercent(zoom)} %`;
    for (const button of zoomBar.querySelectorAll('button')) button.disabled = comparisonMode();
    if (comparisonMode()) panning = null;
    view.style.cursor = comparisonMode() ? 'default' : panning ? 'grabbing' : 'grab';
  };
  const zoomBtnStyle = 'min-height: 24px; min-width: 24px';
  const zoomBar = h('div', { class: 'adjust-zoom', style: 'display: flex; gap: 4px; align-items: center; margin-top: 4px' },
    h('button', {
      class: 'btn', style: zoomBtnStyle, title: t('Verkleinern'),
      onclick: () => {
        if (comparisonMode()) return;
        const v = viewSize();
        zoom = zoomAtCursor(zoom, v.w / 2, v.h / 2, 1 / ZOOM_STEP, srcW, srcH, v.w, v.h);
        syncZoomLabel(); drawPreview();
      },
    }, '−'),
    h('button', {
      class: 'btn', style: zoomBtnStyle, title: t('Vergrößern'),
      onclick: () => {
        if (comparisonMode()) return;
        const v = viewSize();
        zoom = zoomAtCursor(zoom, v.w / 2, v.h / 2, ZOOM_STEP, srcW, srcH, v.w, v.h);
        syncZoomLabel(); drawPreview();
      },
    }, '+'),
    h('button', {
      class: 'btn', style: 'min-height: 24px', title: t('Ansicht zurücksetzen'),
      onclick: () => { if (comparisonMode()) return; zoom = resetZoomView(); syncZoomLabel(); drawPreview(); },
    }, t('Einpassen')),
    zoomLabel,
  );
  let timer = 0;
  const drawPreview = () => {
    syncZoomLabel();
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      const ctx = view.getContext('2d')!;
      const dpr = window.devicePixelRatio || 1;
      const W = view.clientWidth || 420,
        H = view.clientHeight || 300;
      view.width = Math.round(W * dpr);
      view.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, W, H);
      const s = shape();
      const src: CanvasImageSource | null = showOrig ? assetImageOf(s) : displayCanvas(s, first.m, ed.imgOutput(li), true);
      if (!src) return;
      const sw = (src as HTMLCanvasElement).width || (src as HTMLImageElement).naturalWidth,
        sh = (src as HTMLCanvasElement).height || (src as HTMLImageElement).naturalHeight;
      if (!showOrig) { srcW = sw; srcH = sh; }
      if (oneToOne && !showOrig) {
        // Mitte des Bildes, ein Bildschirmpunkt je Laserpunkt
        ctx.imageSmoothingEnabled = false;
        const cw = W * dpr,
          ch = H * dpr;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(src, Math.max(0, (sw - cw) / 2), Math.max(0, (sh - ch) / 2), Math.min(sw, cw), Math.min(sh, ch), Math.max(0, (cw - sw) / 2), Math.max(0, (ch - sh) / 2), Math.min(sw, cw), Math.min(sh, ch));
        return;
      }
      if (!showOrig) zoom = clampPan(zoom, sw, sh, W, H);
      const o = imageOrigin(sw, sh, W, H, showOrig ? resetZoomView() : zoom);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(src, o.x, o.y, sw * o.scale, sh * o.scale);
    }, 40);
  };
  // Rad = Zoom auf Cursor, Ziehen = Pan, Doppelklick (links wie Mitte) = Fit.
  view.style.touchAction = 'none';
  view.style.cursor = 'grab';
  view.addEventListener('wheel', (e: WheelEvent) => {
    if (comparisonMode()) return;
    e.preventDefault();
    const r = view.getBoundingClientRect();
    zoom = zoomAtCursor(zoom, e.clientX - r.left, e.clientY - r.top, e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP, srcW, srcH, r.width || 420, r.height || 300);
    syncZoomLabel(); drawPreview();
  }, { passive: false });
  view.addEventListener('pointerdown', (e: PointerEvent) => {
    if ((e.button !== 0 && e.button !== 1) || comparisonMode()) return;
    try { view.setPointerCapture(e.pointerId); } catch { /* Kopf-Test */ }
    view.style.cursor = 'grabbing';
    panning = { x: e.clientX, y: e.clientY, ox: zoom.ox, oy: zoom.oy };
  });
  view.addEventListener('pointermove', (e: PointerEvent) => {
    if (!panning) return;
    const v = viewSize();
    zoom = panBy({ z: zoom.z, ox: panning.ox + (e.clientX - panning.x), oy: panning.oy + (e.clientY - panning.y) }, 0, 0, srcW, srcH, v.w, v.h);
    syncZoomLabel(); drawPreview();
  });
  const endPan = () => { panning = null; view.style.cursor = comparisonMode() ? 'default' : 'grab'; };
  view.addEventListener('pointerup', endPan);
  view.addEventListener('pointercancel', endPan);
  view.addEventListener('dblclick', () => { if (comparisonMode()) return; zoom = resetZoomView(); syncZoomLabel(); drawPreview(); });
  const setAdj = (patch: Partial<ImageAdjust>) => {
    Object.assign(adj, patch);
    ed.setImageAdjust(targets, patch, false);
    drawPreview();
  };
  const sB = slider(t('Helligkeit'), -100, 100, 1, adj.brightness, (v) => setAdj({ brightness: v }));
  const sC = slider(t('Kontrast'), -100, 100, 1, adj.contrast, (v) => setAdj({ contrast: v }));
  const sG = slider(t('Gamma'), 0.1, 4, 0.01, adj.gamma, (v) => setAdj({ gamma: v }));
  const sS = slider(t('Schärfen (%)'), 0, 300, 1, adj.sharpen, (v) => setAdj({ sharpen: v }));
  const sR = slider(t('Radius'), 1, 10, 0.5, adj.sharpenRadius, (v) => setAdj({ sharpenRadius: v }));
  const sD = slider(t('Entrauschen'), 0, 50, 1, adj.denoise, (v) => setAdj({ denoise: v }));
  const layerForm = h('div', { class: 'form' }, ...imageLayerFields(ed, li, true, drawPreview, liveLayerRaster(ed, li)));

  // Presets: Anpassungen und Bildmodus unter einem Namen merken
  let presets = loadPresets();
  const presetSel = h('select', { title: t('Gespeichertes Preset anwenden') }) as HTMLSelectElement;
  const presetName = h('input', { type: 'text', placeholder: t('Name für neues Preset') }) as HTMLInputElement;
  const delBtn = h('button', { class: 'btn', title: t('Gewähltes Preset löschen') }, t('Löschen')) as HTMLButtonElement;
  const renderPresets = (selected = '') => {
    presetSel.replaceChildren(
      h('option', { value: '' }, presets.length ? t('– Preset wählen –') : t('– noch keine Presets –')),
      ...presets.map((p) => h('option', { value: p.name, selected: p.name === selected }, p.name)),
    );
    delBtn.disabled = !presetSel.value;
  };
  presetSel.addEventListener('change', () => {
    const p = presets.find((x) => x.name === presetSel.value);
    delBtn.disabled = !p;
    if (!p) return;
    presetName.value = p.name;
    sB.set(p.adjust.brightness), sC.set(p.adjust.contrast), sG.set(p.adjust.gamma);
    sS.set(p.adjust.sharpen), sR.set(p.adjust.sharpenRadius), sD.set(p.adjust.denoise);
    ed.updateImgLayer(li, p.output, false);
    layerForm.replaceChildren(...imageLayerFields(ed, li, true, drawPreview, liveLayerRaster(ed, li)));
    setAdj({ ...p.adjust });
  });
  const savePresetNow = async () => {
    const name = presetName.value.trim();
    if (!name) return presetName.focus();
    if (presets.some((p) => p.name === name) && !await confirmAsync(t('Preset „{name}“ überschreiben?', { name }))) return;
    presets = savePreset({ name, adjust: { ...adj }, output: presetOutput(ed.imgLayer(li)) });
    renderPresets(name);
  };
  presetName.addEventListener('keydown', (e) => e.key === 'Enter' && (e.preventDefault(), savePresetNow()));
  delBtn.addEventListener('click', async () => {
    const name = presetSel.value;
    if (!name || !await confirmAsync(t('Preset „{name}“ löschen?', { name }))) return;
    presets = deletePreset(name);
    renderPresets();
  });
  renderPresets();
  const chk = (label: string, f: (v: boolean) => void) =>
    h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: (e: Event) => (f((e.target as HTMLInputElement).checked), drawPreview()) }), label);
  let applied = false;
  const dlg = h(
    'dialog',
    { class: 'adjust-dialog' },
    h('h3', {}, targets.length > 1 ? t('Bild anpassen ({n} Bilder)', { n: targets.length }) : t('Bild anpassen')),
    h(
      'div',
      { class: 'adjust-body' },
      h('div', { class: 'adjust-left' },
        view,
        zoomBar,
        h('div', { class: 'checks' }, chk(t('Original zeigen'), (v) => (showOrig = v)), chk(t('Ausschnitt 1:1'), (v) => (oneToOne = v))),
      ),
      h('div', { class: 'adjust-right' },
        h('div', { class: 'form-title' }, t('Preset')),
        h('div', { class: 'form' },
          h('label', {}, t('Anwenden')), h('span', { class: 'preset-row' }, presetSel, delBtn),
          h('label', {}, t('Speichern')), h('span', { class: 'preset-row' }, presetName, h('button', { class: 'btn', title: t('Aktuelle Anpassungen und Bildmodus als Preset speichern'), onclick: savePresetNow }, t('Speichern'))),
        ),
        h('div', { class: 'form-title' }, t('Anpassen')),
        h('div', { class: 'form' }, ...sB.el, ...sC.el, ...sG.el),
        h('div', { class: 'form-title' }, t('Schärfen')),
        h('div', { class: 'form' }, ...sS.el, ...sR.el, ...sD.el),
        h('div', { class: 'form-title' }, t('Layer {layer}: Bildausgabe', { layer: layerLabel(li) })),
        layerForm,
      ),
    ),
    h('div', { class: 'note' }, t('Die Arbeitsfläche zeigt das Ergebnis live. Bildmodus und Auflösung gelten für alle Bilder des Layers.')),
    h(
      'div',
      { class: 'dialog-buttons' },
      h('button', {
        class: 'btn',
        onclick: () => {
          const d = { brightness: 0, contrast: 0, gamma: 1, sharpen: 0, sharpenRadius: 1, denoise: 0 };
          sB.set(0), sC.set(0), sG.set(1), sS.set(0), sR.set(1), sD.set(0);
          setAdj(d);
        },
      }, t('Zurücksetzen')),
      h('span', { style: 'flex:1' }),
      h('button', { class: 'btn', onclick: () => dlg.close() }, t('Abbrechen')),
      h('button', {
        class: 'btn primary',
        onclick: () => {
          applied = true;
          dlg.close();
        },
      }, t('Übernehmen')),
    ),
  );
  // Desktop-App: das Ergebnis kommt nachträglich aus dem Rust-Kern
  const offReady = onImageReady(drawPreview);
  dlg.addEventListener('close', () => {
    clearTimeout(timer);
    offReady();
    const newAdj = targets.map((o) => ({ ...(o.shape as ImageShape).adjust }));
    const newLayer = { ...ed.imgLayer(li) };
    const newRaster = rasterOf();
    // Ausgangszustand herstellen; bei „Übernehmen“ die Änderung als ein Undo-Schritt wieder anwenden
    targets.forEach((o, k) => ((o.shape as ImageShape).adjust = origAdj[k]));
    Object.assign(ed.imgLayer(li), origLayer);
    Object.assign(ed.layer(li), origRaster);
    if (applied && (JSON.stringify(newAdj) !== JSON.stringify(origAdj) || JSON.stringify(newLayer) !== JSON.stringify(origLayer) || JSON.stringify(newRaster) !== JSON.stringify(origRaster))) {
      ed.snapshot(t('Bild anpassen'));
      targets.forEach((o, k) => ((o.shape as ImageShape).adjust = newAdj[k]));
      Object.assign(ed.imgLayer(li), newLayer);
      Object.assign(ed.layer(li), newRaster);
    }
    ed.emit('doc');
    dlg.remove();
  });
  dlg.addEventListener('keydown', (e) => e.stopPropagation());
  document.body.append(dlg);
  dlg.showModal();
  drawPreview();
}

function assetImageOf(s: ImageShape): HTMLImageElement | null {
  return assetImage(s.asset);
}

// ---------- Bild nachzeichnen ----------

let traceState = { threshold: 128, ignoreLess: 10, smooth: 0.3, deleteImage: false, centerline: false };

export function openTraceDialog(ed: Editor) {
  const o = ed.selImages()[0];
  if (!o) {
    ed.hint = t('Erst ein Bild auswählen.');
    ed.emit('tool');
    return;
  }
  const st = { ...traceState };
  const info = h('div', { class: 'note' }, ' ');
  let subs: SubPath[] = [];
  let timer = 0;
  const preview = () => {
    clearTimeout(timer);
    info.textContent = t('Berechne …');
    timer = window.setTimeout(() => {
      const t0 = performance.now();
      subs = ed.traceImage(o, st);
      ed.setPreview(subs);
      const nodes = subs.reduce((n, sp) => n + sp.nodes.length, 0);
      info.textContent = st.centerline
        ? `${tn('{n} Linie', '{n} Linien', subs.length)}, ${tn('{n} Knoten|one', '{n} Knoten', nodes)}${t(' ({ms} ms). Orange gestrichelt: Vorschau.', { ms: Math.round(performance.now() - t0) })}`
        : `${tn('{n} Kontur', '{n} Konturen', subs.length)}, ${tn('{n} Knoten|one', '{n} Knoten', nodes)}${t(' ({ms} ms). Orange gestrichelt: Vorschau.', { ms: Math.round(performance.now() - t0) })}`;
    }, 120);
  };
  const sT = slider(t('Schwellwert'), 0, 255, 1, st.threshold, (v) => ((st.threshold = v), preview()));
  const sI = slider(t('Kleines ignorieren (px²)'), 0, 500, 1, st.ignoreLess, (v) => ((st.ignoreLess = v), preview()));
  const sS = slider(t('Glättung'), 0, 1, 0.05, st.smooth, (v) => ((st.smooth = v), preview()));
  const del = h('input', { type: 'checkbox', checked: st.deleteImage, onchange: (e: Event) => (st.deleteImage = (e.target as HTMLInputElement).checked) });
  const note = h('div', { class: 'note' });
  const showNote = () =>
    (note.textContent = st.centerline
      ? t('Striche werden auf ihre Mitte ausgedünnt und als offene Pfade nachgezeichnet, z. B. für Handschrift oder Strichzeichnungen. Kurze Seitenäste werden entfernt.')
      : t('Dunkler als der Schwellwert wird zur Fläche. Helligkeit, Kontrast und Gamma aus „Bild anpassen“ wirken mit.'));
  showNote();
  const mode = h('select', {
    onchange: (e: Event) => ((st.centerline = (e.target as HTMLSelectElement).value === 'center'), showNote(), preview()),
  },
    h('option', { value: 'outline', selected: !st.centerline }, t('Umrisse')),
    h('option', { value: 'center', selected: st.centerline }, t('Mittellinien')),
  ) as HTMLSelectElement;
  let applied = false;
  const dlg = h(
    'dialog',
    { class: 'offset-dialog trace-dialog' },
    h('h3', {}, t('Bild nachzeichnen')),
    h('div', { class: 'form' }, h('label', {}, t('Art')), mode, ...sT.el, ...sI.el, ...sS.el, h('span', { class: 'checks' }, h('label', { class: 'check' }, del, t('Bild danach löschen')))),
    note,
    info,
    h(
      'div',
      { class: 'dialog-buttons' },
      h('button', { class: 'btn', onclick: () => dlg.close() }, t('Abbrechen')),
      h('button', { class: 'btn primary', onclick: () => ((applied = true), dlg.close()) }, t('Übernehmen')),
    ),
  );
  dlg.addEventListener('close', () => {
    clearTimeout(timer);
    ed.setPreview(null);
    if (applied) {
      traceState = st;
      subs = ed.traceImage(o, st);
      ed.commitTrace(o, subs, st.deleteImage, st.centerline);
    }
    dlg.remove();
  });
  dlg.addEventListener('keydown', (e) => e.stopPropagation());
  document.body.append(dlg);
  dlg.showModal();
  preview();
}
