// Layer-Einstellungen (wie der Cut Settings Editor in LightBurn): öffnet per Doppelklick auf einen Layer.
// Bearbeitet wird eine Kopie; „Übernehmen“ schreibt alles als einen Undo-Schritt zurück.
// Sub-Layer bearbeiten dieselben Formen nach dem Layer (z. B. erst füllen, dann ausschneiden) und haben eigene Reiter.
import type { Editor } from './editor';
import { h, numInput, setTrustedSvg, speedInput } from './dom';
import { cleanEffect, cleanLayerType, CutSettings, cutSettings, cutsThrough, defaultSubLayer, EffectFill, EffectMod, FillOrder, FillStyle, isCutLayer, Layer, LAYER_TYPES, LayerMode, layerLabel, layerTypeName, PALETTE, SubLayer } from './model';
import { t } from './i18n';
import { displaySpeedUnit } from './units';
import { resetSettings } from './layerCategories';
import { lookEditor } from './view3d/lookui';
import { guessLook, lookName, resolveLook } from './view3d/looks';
import { library } from './materials';
import { imageLayerFields } from './imageLayerFields';
import { imageCutSettings, type ImageCut } from './imageCut';
import { fieldActive } from './generators/index';
import { computeFill, fillParams, fillPatterns, getFillPattern } from './plugins/fills';
import { clipFillPaths, effectModulation, modStep, powerAlong } from './effectFill';
import { learnEvent } from './learnEvents';
import { simpleDialogs } from './workspaces';

/** Opens "Adjust Image" for a layer; set by the UI module (it lives there) */
let openAdjust: ((ed: Editor, layer: number) => void) | null = null;
export const setAdjustOpener = (fn: (ed: Editor, layer: number) => void) => (openAdjust = fn);

export function openLayerDialog(ed: Editor, i: number) {
  learnEvent('layer');
  const L = ed.layer(i);
  const c: CutSettings = cutSettings(L);
  // Images use speed, power and passes of the layer; their own image settings are edited live and reverted on cancel
  const parts = ed.layerParts(i);
  const vecs = parts.vec || !parts.img;
  const origImg = parts.img ? { ...ed.imgLayer(i) } : null;
  // Separate working copy: the image cut is optional and committed as one undo step with the layer.
  const imgCut: ImageCut | null = parts.img ? structuredClone(imageCutSettings(origImg ?? undefined)) : null;
  let name = L.name;
  let output = L.output;
  c.sub = c.sub?.map((s) => structuredClone(s)) ?? [];
  const subs = c.sub;
  /** Bearbeiteter Reiter: -1 = Layer, sonst Index des Sub-Layers */
  let tab = -1;
  type Entry = Omit<CutSettings, 'air' | 'look' | 'sub'>;
  const cur = (): Entry => (tab < 0 ? c : subs[tab]);

  const num = (get: () => number, set: (v: number) => void, min: number, max: number, int = false, title?: string) => {
    const el = numInput('', (v) => {
      set(Math.max(min, Math.min(max, int ? Math.round(v) : v)));
      el.value = String(get());
    }, title);
    el.value = String(get());
    return el;
  };
  const speed = (get: () => number, set: (v: number) => void) => speedInput('', get, set, t('Geschwindigkeit'));
  const check = (label: string, get: () => boolean, set: (v: boolean) => void, title?: string, after?: () => void) =>
    h('label', { class: 'check', title }, h('input', { type: 'checkbox', checked: get(), onchange: (e: Event) => (set((e.target as HTMLInputElement).checked), after?.()) }), label);
  const row = (label: string, el: HTMLElement, title?: string) => {
    // Zugänglicher Name: Label und Eingabe sind Geschwister, daher bekommt das Feld den Namen direkt
    if ((el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') && !el.hasAttribute('aria-label') && !el.hasAttribute('aria-labelledby')) el.setAttribute('aria-label', label);
    return [h('label', { title }, label), el];
  };

  const tabBar = h('div', { class: 'tab-bar', role: 'tablist' });
  /** Sub-Layer k entfernen; danach den benachbarten Reiter (oder den Layer) zeigen */
  const removeSub = (k: number) => {
    if (k < 0 || k >= subs.length) return;
    subs.splice(k, 1);
    if (tab === k) tab = Math.min(k, subs.length - 1);
    else if (tab > k) tab--;
    render();
  };
  const generalForm = h('div', { class: 'form' });
  const geomForm = h('div', { class: 'form' });
  const modeBox = h('div');
  const render = () => {
    const e = cur();
    tabBar.replaceChildren(
      h('button', { type: 'button', class: `tab${tab < 0 ? ' on' : ''}`, onclick: () => ((tab = -1), render()) }, t('Layer')),
      ...subs.map((s, k) =>
        h('span', { class: `tab sub-tab${tab === k ? ' on' : ''}${s.output ? '' : ' off'}` },
          h('button', {
            type: 'button',
            title: s.output ? '' : t('Nicht ausgegeben'),
            onclick: () => ((tab = k), render()),
          }, ((s.name ?? '').trim() || t('Sub-Layer {n}', { n: k + 1 }))),
          h('button', {
            type: 'button',
            class: 'sub-del',
            title: t('Sub-Layer entfernen'),
            onclick: (ev: Event) => (ev.stopPropagation(), removeSub(k)),
          }, '×'),
        ),
      ),
      h('button', {
        class: 'btn small',
        title: t('Weitere Bearbeitung derselben Formen nach diesem Layer, z. B. erst gravieren, dann ausschneiden'),
        onclick: () => {
          subs.push(defaultSubLayer(c.mode === 'fill' ? 'line' : 'fill'));
          tab = subs.length - 1;
          render();
        },
      }, t('+ Sub-Layer')),
    );
    const modeSel = h('select', {
      onchange: (ev: Event) => {
        e.mode = (ev.target as HTMLSelectElement).value as LayerMode;
        render();
      },
    },
      h('option', { value: 'line', selected: e.mode === 'line' }, t('Linie')),
      h('option', { value: 'fill', selected: e.mode === 'fill' }, t('Füllen')),
    );
    // Layer-Art (#265): gilt für den ganzen Layer samt Sub-Layern; Automatisch = wie bisher aus Modus und Sub-Layern
    const working = { ...c, sub: subs } as Layer;
    const typeSel = h('select', {
      title: t('Was der Layer am Werkstück tut. Gravieren und Markieren schneiden nicht durch, auch geschlossene Formen nicht: In der 3D-Ansicht, der Konstruktionsprüfung und beim Verschachteln liegen sie auf dem Teil. Der G-Code bleibt gleich.'),
      onchange: (ev: Event) => {
        const v = cleanLayerType((ev.target as HTMLSelectElement).value);
        if (v) c.layerType = v;
        else delete c.layerType;
        render();
      },
    },
      h('option', { value: '', selected: !c.layerType }, t('Automatisch ({name})', { name: layerTypeName(isCutLayer(working) ? 'cut' : 'engrave') })),
      ...LAYER_TYPES.map((k) => h('option', { value: k, selected: c.layerType === k }, layerTypeName(k))),
    );
    const sub = tab >= 0 ? subs[tab] : null;
    generalForm.replaceChildren(
      ...(sub
        ? row(t('Name'), h('input', { type: 'text', value: sub.name ?? '', oninput: (ev: Event) => (sub.name = (ev.target as HTMLInputElement).value) }))
        : row(t('Name'), h('input', { type: 'text', value: name, oninput: (ev: Event) => (name = (ev.target as HTMLInputElement).value) }))),
      ...(vecs ? row(t('Modus'), modeSel) : []),
      ...(vecs && !sub ? row(t('Art'), typeSel) : []),
      ...row(`${t('Geschwindigkeit')} (${displaySpeedUnit()})`, speed(() => e.speed, (v) => ((e.speed = v), render()))),
      ...row(t('Max. Leistung (%)'), num(() => e.power, (v) => (e.power = v), 0, 100)),
      ...row(t('Min. Leistung (%)'), num(() => e.minPower, (v) => (e.minPower = v), 0, 100, false, t('Leistung in Ecken (Leistungsrampe) und bei Bildern in Graustufen'))),
      ...row(t('Durchgänge'), num(() => e.passes, (v) => (e.passes = v), 1, 100, true)),
      sub
        ? h('span', { class: 'checks' },
            check(t('Ausgabe'), () => sub.output, (v) => (sub.output = v), t('Sub-Layer beim Lasern ausgeben'), render),
            h('button', { type: 'button', class: 'btn small', onclick: () => removeSub(tab) }, t('Sub-Layer entfernen')),
          )
        : h('span', { class: 'checks' },
            check(t('Air Assist'), () => c.air, (v) => (c.air = v), t('Luftunterstützung während dieses Layers einschalten (M8/M7, aus mit M9). Gilt auch für Bilder und Sub-Layer auf diesem Layer.')),
            check(t('Ausgabe'), () => output, (v) => (output = v), t('Layer beim Lasern ausgeben')),
          ),
    );
    geomForm.replaceChildren(
      ...(!vecs ? [] : row(t('Kerf-Versatz (mm)'), num(() => e.kerf, (v) => (e.kerf = v), -5, 5, false, t('Positiv: Außenkonturen wandern nach außen, Löcher nach innen. Etwa die halbe Schnittbreite eintragen, damit Teile maßhaltig werden. Nur geschlossene Konturen (Kerf → Tabs → Perforation; Fill kerft die Hülle, Bilder ohne Kerf).')))),
      ...(row(t('Z-Versatz (mm)'), num(() => e.zOffset, (v) => (e.zOffset = v), -50, 50, false, t('Fokus beim ersten Durchgang verschieben, positiv = tiefer ins Material. Braucht eine Z-Achse (Geräteeinstellungen); bezogen auf die Höhe beim Start.')))),
      ...(row(t('Je Durchgang tiefer (mm)'), num(() => e.zStep, (v) => (e.zStep = v), -20, 20, false, t('Fokus nach jedem Durchgang um diesen Wert tiefer setzen, z. B. bei dickem Material. Am Ende fährt Z zurück.')))),
    );
    modeBox.replaceChildren(...(vecs ? [e.mode === 'line'
      ? fold(t('Linie'), !simple || lineExtrasOn(e), t('Haltestege, doppelte Linien, Perforation, Anschnitt, Leistungsrampe und Pause'), lineSection(e))
      : fold(t('Füllen'), true, t('Füllart, Zeilenabstand und Schraffuroptionen'), fillSection(e))] : []));
    lookGroup.hidden = !!sub;
    lookNote.hidden = cutsThrough(working);
    imageGroup.hidden = !!sub;
    imageCutGroup.hidden = !!sub;
    if (!sub) { renderImage(); renderImageCut(); }
    if (simple) markAdvanced();
  };
  const lineExtrasOn = (e: Entry) => e.tabs.enabled || e.dedup || e.perf.enabled || e.lead.leadIn || e.lead.leadOut || e.lead.overcut > 0 || e.ramp.enabled || e.dwell.start > 0 || e.dwell.end > 0 || e.dwell.cutThrough;

  const lineSection = (c: Entry, suffix = '') => {
    const T = c.tabs;
    const box = h('div', { class: 'form' });
    const fill = () => {
      box.replaceChildren(
        h('span', { class: 'checks' }, check(t('Haltestege (Tabs) setzen'), () => T.enabled, (v) => (T.enabled = v), t('An diesen Stellen bleibt der Laser aus, damit ausgeschnittene Teile nicht herausfallen'), fill)),
        ...(T.enabled
          ? [
              ...row(t('Steglänge (mm)'), num(() => T.size, (v) => (T.size = v), 0.05, 50)),
              h('label', {}, t('Verteilung')),
              h('span', { class: 'radios' },
                h('label', {}, h('input', { type: 'radio', name: `tabs-${i}${suffix}`, checked: T.useCount, onchange: () => ((T.useCount = true), fill()) }), t('Anzahl')),
                h('label', {}, h('input', { type: 'radio', name: `tabs-${i}${suffix}`, checked: !T.useCount, onchange: () => ((T.useCount = false), fill()) }), t('Abstand')),
              ),
              ...(T.useCount
                ? row(t('Stege je Form'), num(() => T.count, (v) => (T.count = v), 1, 100, true))
                : row(t('Abstand (mm)'), num(() => T.spacing, (v) => (T.spacing = v), 1, 10000))),
              ...row(t('Max. Stege je Form'), num(() => T.maxTabs, (v) => (T.maxTabs = v), 0, 1000, true, t('0 = unbegrenzt'))),
              ...row(t('Min. Stege je Form'), num(() => T.minTabs, (v) => (T.minTabs = v), 1, 1000, true, t('Die Passform-Regel (Stege höchstens halber Umfang) gewinnt bei zu kleinen Formen'))),
              ...row(t('Stegleistung (%)'), num(() => T.tabPower, (v) => (T.tabPower = v), 0, 100, false, t('0 = Laser aus wie bisher, darüber schneidet der Steg mit reduzierter Leistung'))),
              h('span', { class: 'checks' }, check(t('Innere Formen auslassen'), () => T.skipInner, (v) => (T.skipInner = v), t('Löcher und Formen innerhalb anderer Formen fallen heraus und brauchen keine Stege'))),
              h('div', {}, h('button', { type: 'button', class: 'btn small', title: t('Automatische Stege dieses Layers entfernen'), onclick: () => ((T.enabled = false), fill()) }, t('Stege entfernen'))),
            ]
          : []),
      );
    };
    fill();
    return h('div', {}, box, dedupSection(c), perfSection(c), leadSection(c, suffix), rampSection(c), dwellSection(c));
  };

  const dwellSection = (c: Entry) => {
    const D = c.dwell;
    return fold(t('Pause'), D.start > 0 || D.end > 0 || D.cutThrough, t('Beruhigungspause vor und nach jedem Schnitt; mit Anstechen brennt der Strahl die Startpause über (dicke Materialien). Smoothieware: nur Pause ohne Strahl. Ruida-Steuerungen: keine Pausen.'),
      h('div', { class: 'form' },
        ...row(t('Startpause (ms)'), num(() => D.start, (v) => (D.start = v), 0, 60000, true)),
        ...row(t('Endpause (ms)'), num(() => D.end, (v) => (D.end = v), 0, 60000, true)),
        h('span', { class: 'checks' }, check(t('Anstechen (Cut-Through)'), () => D.cutThrough, (v) => (D.cutThrough = v), t('Strahl während der Startpause einschalten, damit der Schnitt sicher durchdringt (nicht bei Smoothieware/Ruida)'))),
        ...row(t('Anstechleistung (%)'), num(() => D.power, (v) => (D.power = v), 0, 100)),
      ),
    );
  };

  const dedupSection = (c: Entry) =>
    fold(t('Doppelte Linien'), c.dedup, t('Beim Export deckungsgleiche Linien nur einmal schneiden (opt-in pro Bearbeitung). Die zusammengefassten Stellen zeigt die Vorschau markiert.'),
      h('div', { class: 'form' },
        h('span', { class: 'checks' }, check(t('Doppelte Linien beim Export entfernen'), () => c.dedup, (v) => (c.dedup = v))),
        ...row(t('Toleranz (mm)'), num(() => c.dedupTol, (v) => (c.dedupTol = v), 0.01, 0.5, false, t('Abstand, unter dem Linien als deckungsgleich gelten (wie in der Konstruktionsprüfung).'))),
      ),
    );

  /** Aufklappbarer Abschnitt, offen, wenn die Funktion eingeschaltet ist */
  const fold = (title: string, open: boolean, tip: string, ...body: HTMLElement[]) =>
    h('details', { class: 'cut-extra', open }, h('summary', { title: tip }, title), ...body);

  /** Gruppierte Dialogabschnitte (A-13): kurze Kernparameter oben, seltene unten */
  const generalGroup = fold(t('Allgemein'), true, t('Name, Modus, Geschwindigkeit, Leistung, Durchgänge und Ausgabe'), generalForm);
  const geomGroup = fold(t('Geometrie'), true, t('Kerf-Versatz und Fokuslage (Z)'), geomForm);

  const perfSection = (c: Entry) => {
    const P = c.perf;
    return fold(t('Perforation'), P.enabled, t('Gestrichelt schneiden: abwechselnd ein Stück schneiden und eine Lücke stehen lassen, z. B. für Abreißkanten oder Falzlinien'),
      h('div', { class: 'form' },
        h('span', { class: 'checks' }, check(t('Perforieren'), () => P.enabled, (v) => (P.enabled = v))),
        ...row(t('Schnittlänge (mm)'), num(() => P.on, (v) => (P.on = v), 0.01, 1000)),
        ...row(t('Lücke (mm)'), num(() => P.off, (v) => (P.off = v), 0, 1000)),
      ),
    );
  };

  const leadSection = (c: Entry, suffix = '') => {
    const Ld = c.lead;
    const box = h('div', { class: 'form' });
    const fill = () =>
      box.replaceChildren(
        h('span', { class: 'checks' },
          check(t('Anschnitt (Lead-In)'), () => Ld.leadIn, (v) => (Ld.leadIn = v), t('Der Schnitt beginnt neben der Kontur, so bleibt am Startpunkt keine Brandstelle')),
          check(t('Auslauf (Lead-Out)'), () => Ld.leadOut, (v) => (Ld.leadOut = v), t('Der Schnitt endet neben der Kontur')),
        ),
        ...row(t('Länge (mm)'), num(() => Ld.length, (v) => (Ld.length = v), 0, 100)),
        h('label', {}, t('Form')),
        h('span', { class: 'radios' },
          h('label', {}, h('input', { type: 'radio', name: `lead-${i}${suffix}`, checked: !Ld.arc, onchange: () => ((Ld.arc = false), fill()) }), t('Gerade')),
          h('label', {}, h('input', { type: 'radio', name: `lead-${i}${suffix}`, checked: Ld.arc, onchange: () => ((Ld.arc = true), fill()) }), t('Bogen')),
        ),
        ...row(Ld.arc ? t('Bogenwinkel (°)') : t('Winkel zur Kontur (°)'), num(() => Ld.angle, (v) => (Ld.angle = v), Ld.arc ? 1 : -90, Ld.arc ? 180 : 90, false, Ld.arc ? t('Wie weit der Bogen um die Ecke führt') : t('90° = senkrecht zur Kontur, 0° = in Verlängerung, negativ = Gegenseite (Material statt Abfall)'))),
        ...row(t('Überschnitt (mm)'), num(() => Ld.overcut, (v) => (Ld.overcut = v), 0, 100, false, t('Nach dem Schließen der Form so weit weiter schneiden, damit sich Anfang und Ende sicher treffen'))),
      );
    fill();
    return fold(t('Anschnitt und Überschnitt'), Ld.leadIn || Ld.leadOut || Ld.overcut > 0, t('Nur für geschlossene Formen. Anschnitt und Auslauf liegen immer auf der Abfallseite: außen bei Außenkonturen, innen bei Löchern.'), box);
  };

  const rampSection = (c: Entry) => {
    const R = c.ramp;
    return fold(t('Leistungsrampe'), R.enabled, t('In Ecken wird die Maschine langsamer; damit sie dort nicht stärker brennt, sinkt die Leistung zur Ecke hin auf die Min. Leistung'),
      h('div', { class: 'form' },
        h('span', { class: 'checks' }, check(t('Leistung in Ecken absenken'), () => R.enabled, (v) => (R.enabled = v))),
        ...row(t('Rampenlänge (mm)'), num(() => R.length, (v) => (R.length = v), 0.05, 50, false, t('Auf dieser Strecke vor und nach der Ecke steigt die Leistung von Min. auf Max.'))),
        ...row(t('Ab Richtungswechsel (°)'), num(() => R.angle, (v) => (R.angle = v), 1, 179, false, t('Nur Ecken, an denen sich die Richtung mindestens so stark ändert'))),
        h('span', { class: 'checks' }, check(t('Auch an Anfang und Ende'), () => R.ends, (v) => (R.ends = v))),
      ),
    );
  };

  // Schematische Füllart-Vorschau im Stil der Vergleichsreferenz: Zeilen mit Richtungspfeilen
  // (bidirektional = wechselnd, sonst alle in Leserichtung), Überfahrweg als grüner Anlauf-/roter
  // Auslaufstrich an den Zeilenenden, Kreuzschraffur als zweiter dünner Satz, Scanwinkel gedreht.
  // Formen-einzeln/Flutfüllung zeigt zwei getrennte Spalten (jede Form für sich), Kontur-folgend Ringe.
  // Reine Darstellung aus den Einstellungen — kein G-Code, keine Nutzertexte (nur Geometrie-Zahlen).
  const fillPreviewSvg = (c: Entry): string => {
    const F = (n: number) => String(Math.round(n * 10) / 10);
    const YS = [30, 45, 60, 75, 90];
    // Pfeil von (x1,y1) nach (x2,y2): Schaft plus Dreiecksspitze
    const arrow = (x1: number, y1: number, x2: number, y2: number, thin: boolean): string => {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy) || 1;
      const hs = thin ? 5 : 7;
      const bx = x2 - (dx / len) * hs;
      const by = y2 - (dy / len) * hs;
      // Normalenversatz für die Spitzenbasis
      const hh = thin ? 2.4 : 3.4;
      const nx = (-dy / len) * hh;
      const ny = (dx / len) * hh;
      const cls = thin ? 'fp-thin' : 'fp-row';
      return `<line x1="${F(x1)}" y1="${F(y1)}" x2="${F(bx)}" y2="${F(by)}" class="${cls}"/>` +
        `<polygon points="${F(x2)},${F(y2)} ${F(bx + nx)},${F(by + ny)} ${F(bx - nx)},${F(by - ny)}" class="${thin ? 'fp-thin-head' : 'fp-head'}"/>`;
    };
    // Anlauf (grün) und Auslauf (rot) über die Formkante hinaus
    const ext = c.overscanOn ? Math.min(Math.max(0, c.overscan), 25) / 100 * 200 : 0;
    const lead = (xEdge: number, y: number, dir: number): string => {
      if (ext < 0.3) return '';
      // Grün läuft in die Zeile hinein, Rot aus ihr heraus
      return `<line x1="${F(xEdge - dir * ext)}" y1="${y}" x2="${F(xEdge)}" y2="${y}" class="fp-in"/>`;
    };
    const trail = (xEdge: number, y: number, dir: number): string => {
      if (ext < 0.3) return '';
      return `<line x1="${F(xEdge)}" y1="${y}" x2="${F(xEdge + dir * ext)}" y2="${y}" class="fp-out"/>`;
    };
    const rowsIn = (L: number, R: number): string => {
      let g = '';
      YS.forEach((y, k) => {
        const ltr = c.bidirectional ? k % 2 === 0 : true;
        const dir = ltr ? 1 : -1;
        const x0 = ltr ? L : R;
        const x1 = ltr ? R : L;
        g += lead(x0, y, dir) + arrow(x0, y, x1, y, false) + trail(x1, y, dir);
      });
      return g;
    };
    const hatchIn = (L: number, R: number): string => {
      // Zweiter Satz, 90° gedreht: dünne Pfeile, Richtungswechsel wie die Hauptzeilen
      let g = '';
      const n = 4;
      for (let i = 0; i < n; i++) {
        const x = L + ((R - L) * (i + 0.5)) / n;
        const down = c.bidirectional ? i % 2 === 0 : true;
        g += arrow(x, down ? 26 : 94, x, down ? 94 : 26, true);
      }
      return g;
    };
    let body: string;
    if (c.fillStyle === 'offset') {
      const k = Math.max(0, Math.round(c.maxRings));
      const n = k > 0 ? Math.min(k, 5) : 3;
      body = '';
      for (let i = 0; i < n; i++) body += `<rect x="${26 + i * 10}" y="${34 + i * 9}" width="${108 - i * 20}" height="${52 - i * 18}" class="fp-row"/>`;
    } else if (c.fillOrder === 'shape' || c.floodFill) {
      body = rowsIn(14, 72) + rowsIn(88, 146) + (c.crossHatch ? hatchIn(14, 72) + hatchIn(88, 146) : '');
    } else {
      body = rowsIn(20, 140) + (c.crossHatch ? hatchIn(20, 140) : '');
    }
    const rot = c.fillStyle !== 'offset' && c.angle ? ` transform="rotate(${F(c.angle)} 80 60)"` : '';
    return `<svg viewBox="0 0 160 120" class="fill-preview-svg" aria-hidden="true"><g${rot}>${body}</g></svg>`;
  };

  // ---------- Effect fill (#639) ----------
  /** Sample for the preview: a 40 × 30 mm plate with a round hole, so the interval shows at its real density */
  const SAMPLE_W = 40, SAMPLE_H = 30;
  const sampleRings = () => {
    const outer = [{ x: 0, y: 0 }, { x: SAMPLE_W, y: 0 }, { x: SAMPLE_W, y: SAMPLE_H }, { x: 0, y: SAMPLE_H }];
    const hole = Array.from({ length: 48 }, (_, k) => ({ x: 27 + 6 * Math.cos((k / 48) * 2 * Math.PI), y: 15 + 6 * Math.sin((k / 48) * 2 * Math.PI) }));
    return [outer, hole];
  };
  let previewTick = 0;
  /** The pattern on the sample, drawn as it would be lasered: darker = more power */
  const effectPreview = (c: Entry) => {
    const el = h('div', { class: 'fill-preview effect-preview', 'aria-hidden': 'true' });
    const ef = cleanEffect(c.effect);
    const tick = ++previewTick;
    const rings = sampleRings();
    const k = 160 / SAMPLE_W;
    const frame = `<rect x="0.5" y="0.5" width="159" height="119" class="ep-frame"/><circle cx="${27 * k}" cy="${15 * k}" r="${6 * k}" class="ep-frame"/>`;
    setTrustedSvg(el, `<svg viewBox="0 0 160 120" class="fill-preview-svg" aria-hidden="true">${frame}</svg>`);
    const req = { areas: [rings.map((r) => r.flatMap((q) => [q.x, q.y]))], interval: Math.max(0.01, c.interval), seed: ef.seed };
    void computeFill(ef.pattern, ef.params, req).then((r) => {
      if (tick !== previewTick || !el.isConnected) return;
      if ('error' in r) {
        el.replaceChildren(h('div', { class: 'note' }, r.error));
        return;
      }
      const b = { x0: 0, y0: 0, x1: SAMPLE_W, y1: SAMPLE_H };
      const mod = effectModulation(ef, b);
      const sMax = 1, sMin = Math.min(1, c.power > 0 ? Math.max(0, c.minPower) / c.power : 0);
      // Segments by power in ten steps, one path element per step
      const byStep = new Map<number, string[]>();
      const len = { v: 0 };
      const F = (v: number) => String(Math.round(v * k * 10) / 10);
      for (const p of clipFillPaths(r.paths, rings)) {
        const { pts, s: ps } = powerAlong(p, sMin, sMax, mod, modStep(ef, b), len);
        for (let i = 1; i < pts.length; i++) {
          const st = Math.round(ps[i - 1] * 10);
          if (!st) continue;
          let list = byStep.get(st);
          if (!list) byStep.set(st, (list = []));
          // y down on screen
          list.push(`M${F(pts[i - 1].x)} ${F(SAMPLE_H - pts[i - 1].y)}L${F(pts[i].x)} ${F(SAMPLE_H - pts[i].y)}`);
        }
      }
      const w = Math.max(0.6, Math.min(2.5, c.interval * k * 0.35));
      let body = '';
      for (const [st, d] of [...byStep].sort((a, b) => a[0] - b[0])) body += `<path d="${d.join('')}" class="ep-path" stroke-width="${w.toFixed(2)}" opacity="${(0.15 + 0.85 * (st / 10)).toFixed(2)}"/>`;
      setTrustedSvg(el, `<svg viewBox="0 0 160 120" class="fill-preview-svg" aria-hidden="true">${frame}${body}</svg>`);
    });
    return el;
  };

  /** Pattern choice, its own parameters, seed and power modulation */
  const effectFields = (c: Entry): HTMLElement[] => {
    const ef: EffectFill = (c.effect = cleanEffect(c.effect));
    const patterns = fillPatterns();
    const x = getFillPattern(ef.pattern);
    const pick = h('select', {
      onchange: (e: Event) => {
        ef.pattern = (e.target as HTMLSelectElement).value;
        ef.params = {};
        render();
      },
    },
      ...patterns.map((p) => h('option', { value: p.id, selected: p.id === ef.pattern }, p.name)),
      ...(x ? [] : [h('option', { value: ef.pattern, selected: true }, t('{id} (nicht installiert)', { id: ef.pattern }))]),
    );
    const out: HTMLElement[] = [...row(t('Muster'), pick, x?.desc || undefined)];
    if (x?.desc) out.push(h('span', { class: 'sub note' }, x.desc));
    if (x) {
      const p = fillParams(x, ef.params);
      for (const sp of x.schema) {
        if (sp.type === 'data' || sp.type === 'text' || !fieldActive(sp, p)) continue;
        const set = (v: number | string | boolean) => {
          ef.params = { ...p, [sp.key]: v };
          render();
        };
        if (sp.type === 'bool') out.push(h('span', { class: 'checks' }, check(sp.label, () => p[sp.key] === true, set, sp.title)));
        else if (sp.type === 'enum')
          out.push(...row(sp.label, h('select', { onchange: (e: Event) => set((e.target as HTMLSelectElement).value) }, ...sp.options.map(([v, label]) => h('option', { value: v, selected: p[sp.key] === v }, label))), sp.title));
        else {
          const unit = sp.type === 'length' ? ' (mm)' : sp.type === 'angle' ? ' (°)' : '';
          out.push(...row(sp.label + unit, num(() => Number(p[sp.key]), set, sp.min, sp.max, sp.type === 'int', sp.title), sp.title));
        }
      }
    }
    const seed = num(() => ef.seed, (v) => ((ef.seed = v), render()), 0, 999999, true, t('Gleicher Zufallswert, gleiches Muster'));
    out.push(...row(t('Zufallswert'), h('span', { class: 'overscan-field' }, seed,
      h('button', { type: 'button', class: 'btn small', title: t('Neuen Zufallswert wählen'), onclick: () => ((ef.seed = Math.floor(Math.random() * 1e6)), render()) }, t('Neu würfeln'))),
    t('Gleicher Zufallswert, gleiches Muster')));
    const mods: [EffectMod, string][] = [['off', t('Keine Variation')], ['noise', t('Rauschen')], ['pulse', t('Puls entlang des Pfads')], ['radial', t('Ringe')], ['gradient', t('Verlauf')]];
    const modTip = t('Die Leistung wechselt zwischen Min. und Max. Leistung des Layers.');
    out.push(...row(t('Leistungsvariation'), h('select', { onchange: (e: Event) => ((ef.mod = (e.target as HTMLSelectElement).value as EffectMod), render()) }, ...mods.map(([v, label]) => h('option', { value: v, selected: ef.mod === v }, label))), modTip));
    if (ef.mod === 'gradient') out.push(...row(t('Richtung (°)'), num(() => ef.modAngle, (v) => ((ef.modAngle = v), render()), -360, 360, false, t('0° = von links nach rechts'))));
    else if (ef.mod !== 'off') {
      const tip = ef.mod === 'noise' ? t('Größe der Flecken') : ef.mod === 'pulse' ? t('Strecke entlang des Pfads für einen Wechsel von schwach zu stark und zurück') : t('Abstand der Ringe');
      out.push(...row(t('Größe (mm)'), num(() => ef.modSize, (v) => ((ef.modSize = v), render()), 0.1, 1000, false, tip), tip));
    }
    if (ef.mod !== 'off') {
      out.push(h('span', { class: 'sub note' }, modTip + (c.minPower >= c.power ? ' ' + t('Min. Leistung liegt nicht unter Max. Leistung: Es gibt nichts zu variieren.') : '')));
    }
    out.push(h('span', { class: 'sub note' }, t('Ab etwa 1 mm Zeilenabstand ist das Muster als Zeichnung zu sehen, bei 0,1–0,2 mm wird es zu einer glänzenden, fühlbaren Oberflächenstruktur. Bei Lasern mit dynamischer Leistung (M4) wirkt die Leistungsvariation zuverlässiger als eine andere Geschwindigkeit.')));
    return out;
  };

  const fillSection = (c: Entry) => {
    const interval = num(() => c.interval, (v) => ((c.interval = v), (lpi.value = String(Math.round(25.4 / v))), render()), 0.01, 5, false, t('Abstand der Füllzeilen in mm'));
    const lpi = num(() => Math.round(25.4 / c.interval), (v) => ((c.interval = Math.round((25.4 / v) * 10000) / 10000), (interval.value = String(c.interval)), render()), 5, 2540, false, t('Zeilen pro Zoll'));
    const maxRingsNote = (): string => {
      const k = Math.max(0, Math.round(c.maxRings));
      if (!k) return t('Unbegrenzt — Ringe folgen der Kontur, bis die Insel verschwindet (kein festes Maß).');
      const mm = String(Math.round((k - 0.5) * c.interval * 100) / 100);
      return t('≈ {mm} mm ab der Kontur: {rings} Ringe à {interval} mm Abstand — nur Schaubild, nicht das Ergebnis.', { mm, rings: k, interval: c.interval });
    };
    const style = h('select', {
      onchange: (e: Event) => {
        c.fillStyle = (e.target as HTMLSelectElement).value as FillStyle;
        if (c.fillStyle === 'effect') {
          c.effect = cleanEffect(c.effect);
        }
        render();
      },
    },
      h('option', { value: 'scan', selected: c.fillStyle !== 'offset' && c.fillStyle !== 'effect' }, t('Zeilenweise')),
      h('option', { value: 'offset', selected: c.fillStyle === 'offset' }, t('Kontur folgend')),
      h('option', { value: 'effect', selected: c.fillStyle === 'effect' }, t('Effekt')),
    );
    const isScan = c.fillStyle !== 'offset' && c.fillStyle !== 'effect';
    // Anzeige-mm zum Überfahrweg: % × (Vorschub mm/s); reine Darstellung, Formel steht in gcode.ts (emitEntry)
    const overscanMm = ((Math.max(0, c.overscan) / 100) * (c.speed / 60)).toFixed(2);
    const order = h('select', {
      disabled: c.floodFill,
      title: c.floodFill ? t('Flutfüllung füllt immer Form für Form') : '',
      onchange: (e: Event) => {
        c.fillOrder = (e.target as HTMLSelectElement).value as FillOrder;
        render();
      },
    },
      h('option', { value: 'all', selected: c.fillOrder === 'all' }, t('Alles zusammen')),
      h('option', { value: 'group', selected: c.fillOrder === 'group' }, t('Gruppenweise')),
      h('option', { value: 'shape', selected: c.fillOrder === 'shape' }, t('Formen einzeln')),
    );
    return h('div', {},
      h('div', { class: 'form' },
        ...row(t('Füllart'), style, t('Zeilenweise: Fläche Zeile für Zeile abtasten. Kontur folgend: Ringe, die dem Umriss nach innen folgen (gut für schmale Rahmen, Schrift und Ornamente).')),
        ...[c.fillStyle === 'effect' ? effectPreview(c) : h('div', { class: 'fill-preview', 'aria-hidden': 'true', svg: fillPreviewSvg(c) })],
        ...(c.fillStyle === 'effect' ? effectFields(c) : []),
        ...(isScan ? row(t('Füllreihenfolge'), order, t('Alles zusammen: alle Formen in einem Durchgang. Gruppenweise: jede oberste Gruppe (sonst alles Ungruppierte) für sich. Formen einzeln: jede Form für sich — weniger Leerfahrt über Leerräume.')) : []),
        ...(isScan ? [h('span', { class: 'checks' }, check(t('Flutfüllung'), () => c.floodFill, (v) => ((c.floodFill = v), render()), t('Pfadplanung über leere Bereiche hinweg statt Zeile für Zeile (nur Zeilenfüllen, füllt immer Form für Form).')))]: []),
        ...row(t('Zeilenabstand (mm)'), interval),
        ...row(t('Zeilen pro Zoll'), lpi),
        ...(c.fillStyle === 'offset'
          ? [
              ...row(t('Max. Ringe'), num(() => c.maxRings, (v) => ((c.maxRings = v), render()), 0, 20000, true, t('0 = unbegrenzt'))),
              h('span', { class: 'sub note' }, maxRingsNote()),
            ]
          : []),
        ...(c.fillStyle !== 'scan'
          ? []
          : [
              ...row(t('Scanwinkel (°)'), num(() => c.angle, (v) => ((c.angle = v), render()), -180, 180, false, t('0° = waagerechte Zeilen, 90° = senkrechte'))),
              h('span', { class: 'checks' }, check(t('Überfahrweg'), () => c.overscanOn, (v) => ((c.overscanOn = v), render()), t('Overscanning: Anlauf- und Auslaufweg am Zeilenende, damit der Rand gleichmäßig wird (aus = kein An-/Auslauf).'))),
              ...(c.overscanOn ? row(t('Überfahrweg (%)'), h('span', { class: 'overscan-field' }, num(() => c.overscan, (v) => ((c.overscan = v), render()), 0, 50, false, t('Anlauf- und Auslaufweg in % der Geschwindigkeit — das sind bei diesem Vorschub ca. {mm} mm je Seite.', { mm: overscanMm })), h('span', { class: 'muted' }, t('≈ {mm} mm je Seite', { mm: overscanMm }))), t('Anlauf- und Auslaufweg in % der Geschwindigkeit — das sind bei diesem Vorschub ca. {mm} mm je Seite.', { mm: overscanMm })) : []),
              h('span', { class: 'checks' },
                check(t('Bidirektional'), () => c.bidirectional, (v) => ((c.bidirectional = v), render()), t('In beide Richtungen lasern (schneller)')),
                check(t('Kreuzschraffur'), () => c.crossHatch, (v) => ((c.crossHatch = v), render()), t('Zweiter Durchgang um 90° gedreht')),
              ),
              h('span', { class: 'checks' },
                check(t('Leistungsrampe im Füllmodus'), () => c.ramp.inFill, (v) => ((c.ramp.inFill = v), render()), t('Leistung an den Kanten von Min. auf Max. hochfahren (nur Zeilenfüllen; Länge und Winkel wie in der Linien-Rampe).')),
                ...(c.ramp.inFill ? [check(t('Auch an Außenkanten'), () => c.ramp.outerEdge, (v) => (c.ramp.outerEdge = v), t('Sonst nur an Innenkanten (Löchern) — Außenkanten bekommen die volle Leistung sofort.'))] : []),
              ),
            ]),
      ),
    );
  };

  // Aussehen der Platten dieses Layers in der 3D-Ansicht
  const autoName = () => {
    const g = guessLook(library.get(L.material)?.material ?? '');
    return g ? t('Automatisch ({name})', { name: lookName(resolveLook(g)) }) : t('Automatisch (Standard der 3D-Ansicht)');
  };
  const lookTip = t('Wie Platten und Gravuren dieses Layers in der 3D-Ansicht aussehen. Automatisch: aus dem Namen des Materials der Bibliothek, sonst der Standard der 3D-Ansicht.');
  // Gravur-, Markierungs- und Füll-Layer bilden keine Platten (#265)
  const lookNote = h('div', { class: 'note' }, t('Dieser Layer bildet keine Platten: Seine Formen werden auf die Platten darunter graviert, im Aussehen von deren Material.'));
  const lookGroup = fold(t('Aussehen in 3D'), false, lookTip, h('div', {},
    h('div', { class: 'form look-form' },
      h('label', {}, t('Material')),
      lookEditor(() => c.look, (v) => (c.look = v), autoName()),
    ),
    lookNote,
  ));

  // Image settings of this layer (only when it holds images). Interval, bidirectional and overscan belong to the
  // layer: shown here, unless the fill section above already shows them
  const imageInner = h('div');
  const imageGroup = fold(vecs ? t('Bilder') : t('Bild'), true, t('Rastereinstellungen des Layers'), imageInner);
  const renderImage = () => {
    if (!parts.img) return;
    const fillShown = vecs && c.mode === 'fill';
    const kids: (HTMLElement | null)[] = [
      h('div', { class: 'form' }, ...imageLayerFields(ed, i, true, undefined, fillShown ? null : { get: () => c, set: (p) => Object.assign(c, p) })),
      fillShown ? h('div', { class: 'note' }, t('Zeilenabstand, Bidirektional und Überfahrweg unter „Füllen“ gelten auch für die Bilder.')) : null,
      openAdjust
        ? h('div', { class: 'layer-tools' }, h('button', {
            type: 'button',
            class: 'btn small',
            title: t('Helligkeit, Kontrast, Schärfen und Vorschau; die Layer-Einstellungen werden dabei übernommen'),
            onclick: () => {
              applied = true;
              dlg.close();
              openAdjust?.(ed, i);
            },
          }, t('Bild anpassen …')))
        : null,
    ];
    imageInner.replaceChildren(...kids.filter((k): k is HTMLElement => !!k));
  };

  // Optionaler Bildschnitt: eigene Linienparameter, standardmäßig aus. Kein Eingriff in die Rastereinstellungen.
  const imageCutBox = h('div', { class: 'form' });
  const imageCutNote = h('div', { class: 'note' });
  const imageCutGroup = fold(t('Bildschnitt (optional)'), false, t('Optionaler Konturschnitt für Bilder, mit eigenen Linienparametern'), imageCutBox);
  const renderImageCut = () => {
    if (!imgCut) return;
    const C = imgCut;
    imageCutGroup.open = C.output;
    const cutImages = ed.doc.objs.filter((o) => o.layer === i && o.shape.kind === 'image' &&
      (o.shape as { cut?: { mode?: string } }).cut?.mode === 'contour');
    const dangling = cutImages.some((o) => !ed.doc.objs.some((c) =>
      c.id === (o.shape as { cut?: { contourId?: number } }).cut?.contourId));
    imageCutNote.hidden = !(dangling || !cutImages.length);
    imageCutNote.textContent = dangling
      ? t('Zugewiesene Schnittkontur fehlt. Schnittkontur erneut zuweisen oder Bildschnitt deaktivieren.')
      : cutImages.length ? '' : t('Ohne zugewiesene Kontur folgt der Schnitt der Bildbegrenzung.');
    const extrasOn = C.tabs.enabled || C.dedup || C.perf.enabled || C.lead.leadIn || C.lead.leadOut || C.lead.overcut > 0 || C.ramp.enabled;
    imageCutBox.replaceChildren(
      h('span', { class: 'checks' }, check(t('Bildschnitt ausgeben'), () => C.output, (v) => (C.output = v), t('Bildschnitt beim Lasern ausgeben (ein Undo-Schritt).'), () => { imageCutGroup.open = C.output; })),
      ...row(`${t('Geschwindigkeit')} (${displaySpeedUnit()})`, speed(() => C.speed, (v) => (C.speed = v))),
      ...row(t('Max. Leistung (%)'), num(() => C.power, (v) => (C.power = v), 0, 100)),
      ...row(t('Min. Leistung (%)'), num(() => C.minPower, (v) => (C.minPower = v), 0, 100)),
      ...row(t('Durchgänge'), num(() => C.passes, (v) => (C.passes = v), 1, 100, true)),
      ...row(t('Kerf-Versatz (mm)'), num(() => C.kerf, (v) => (C.kerf = v), -5, 5)),
      ...row(t('Z-Versatz (mm)'), num(() => C.zOffset, (v) => (C.zOffset = v), -50, 50)),
      ...row(t('Je Durchgang tiefer (mm)'), num(() => C.zStep, (v) => (C.zStep = v), -20, 20)),
      h('span', { class: 'checks' }, check(t('Air Assist'), () => C.air, (v) => (C.air = v))),
      fold(t('Linie'), extrasOn, t('Haltestege, doppelte Linien, Perforation, Anschnitt, Leistungsrampe und Pause'), lineSection(C as unknown as Entry, '-cut')),
      imageCutNote,
    );
  };

  // Simple dialogs (workspace, e.g. Beginner): the basic values stay on top, everything rarely needed sits folded
  // under „Advanced“; a dot on its title shows when something in there is switched on or changed
  const simple = simpleDialogs();
  const advancedInUse = () => {
    const e = cur();
    return !!(e.kerf || e.zOffset || e.zStep || subs.length || imgCut?.output);
  };
  const advancedHead = h('summary', { title: t('Kerf, Z-Versatz, Haltestege, Perforation, Anschnitt, Bildschnitt und Aussehen in 3D') }, t('Erweitert'));
  const advanced = h('details', { class: 'cut-extra layer-advanced' }, advancedHead,
    h('div', { class: 'layer-cols' },
      h('div', { class: 'layer-col' }, geomGroup),
      h('div', { class: 'layer-col' }, ...(parts.img ? [imageCutGroup] : []), lookGroup),
    ));
  const markAdvanced = () => advancedHead.classList.toggle('in-use', advancedInUse());
  if (simple) advanced.open = advancedInUse();
  let applied = false;
  const dlg = h(
    'dialog',
    { class: `layer-dialog${simple ? ' simple' : ''}` },
    h('h3', {}, h('span', { class: 'swatch', style: `background:${PALETTE[i]}` }, layerLabel(i)), ' ', t('Layer-Einstellungen')),
    vecs ? tabBar : null,
    simple
      ? h('div', {},
          h('div', { class: 'layer-cols' },
            h('div', { class: 'layer-col' }, generalGroup),
            h('div', { class: 'layer-col' }, modeBox, ...(parts.img ? [imageGroup] : [])),
          ),
          advanced)
      : h('div', { class: 'layer-cols' },
          h('div', { class: 'layer-col' }, generalGroup, geomGroup),
          h('div', { class: 'layer-col' }, modeBox, ...(parts.img ? [imageGroup, imageCutGroup] : []), lookGroup),
        ),
    h(
      'div',
      { class: 'dialog-buttons' },
      h('button', {
        class: 'btn',
        title: t('Standardwerte für den gewählten Modus'),
        onclick: () => {
          // Voreinstellung der Kategorie des Layers, wenn sie diesen Modus hat (#265), sonst die des Modus
          if (tab < 0) Object.assign(c, { ...resetSettings(i, vecs ? c.mode : 'fill'), mode: c.mode, sub: subs });
          else subs[tab] = { ...defaultSubLayer(subs[tab].mode), output: subs[tab].output, name: subs[tab].name ?? '' } as SubLayer;
          render();
        },
      }, t('Standardwerte')),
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
  render();
  dlg.addEventListener('close', () => {
    // Felder schreiben ihre Werte beim Verlassen; der Klick auf „Übernehmen“ kommt danach
    // Image fields changed the layer live: restore first, so the undo step holds the state before the dialog
    const newImg = origImg ? { ...ed.imgLayer(i) } : null;
    if (origImg) L.img = { ...origImg };
    if (applied) {
      if (imgCut && newImg) {
        const untouched = JSON.stringify(imgCut) === JSON.stringify(imageCutSettings(undefined));
        // Only add a cut field when the user enabled/changed it or the layer already had one.
        if (imgCut.output || origImg?.cut || !untouched) newImg.cut = imgCut;
      }
      const before = JSON.stringify({ ...cutSettings(L), name: L.name, output: L.output, img: origImg ?? undefined });
      const after = { ...c, sub: subs.length ? subs : undefined, name: name.trim() || L.name, output, img: newImg ?? undefined };
      if (JSON.stringify(after) !== before) ed.updateLayer(i, after);
      else ed.emit('doc');
    } else if (origImg) ed.emit('doc');
    dlg.remove();
  });
  dlg.addEventListener('keydown', (e) => e.stopPropagation());
  if (simple) dlg.addEventListener('change', markAdvanced);
  document.body.append(dlg);
  dlg.showModal();
}
