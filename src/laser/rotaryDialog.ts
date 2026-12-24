// Rotary setup dialog.
import { Rotary, RotaryAxis, rotaryCirc, rotaryTestLines, DEFAULT_ROTARY } from '../gcode';
import { dec, t } from '../i18n';
import { h, numInput } from '../dom';
import { machine } from '../machine';
import { runBlocker } from './job';
import { device, deviceChanged, deviceEditBlocked } from './state';

// ---------- Drehachse ----------

/** Drehachse (Rotary) des gewählten Geräts einrichten, wie „Rotary Setup“ in LightBurn */
export function openRotaryDialog() {
  if (deviceEditBlocked()) return;
  const target = device;
  const r: Rotary = { ...DEFAULT_ROTARY, ...target.rotary };
  const rows: HTMLElement[] = [];
  const row = (label: string, el: HTMLElement, title?: string) => {
    const lab = h('label', { title }, label);
    rows.push(lab, el);
    return [lab, el];
  };
  const numField = (get: () => number, set: (v: number) => void, title?: string) => {
    const el = numInput('', (v) => v > 0 && (set(v), update()), title);
    el.value = String(get());
    return el;
  };
  const enabled = h('input', { type: 'checkbox', checked: r.enabled, onchange: (e: Event) => ((r.enabled = (e.target as HTMLInputElement).checked), update()) });
  row(t('Drehachse einschalten'), h('span', {}, enabled));
  const kind = h('select', { onchange: (e: Event) => ((r.kind = (e.target as HTMLSelectElement).value as Rotary['kind']), update()) },
    h('option', { value: 'roller', selected: r.kind === 'roller' }, t('Walzen')),
    h('option', { value: 'chuck', selected: r.kind === 'chuck' }, t('Futter')),
  );
  row(t('Art'), kind);
  const axis = h('select', { onchange: (e: Event) => ((r.axis = (e.target as HTMLSelectElement).value as RotaryAxis), update()) },
    h('option', { value: 'Y', selected: r.axis === 'Y' }, t('Y (Rotary statt Y-Motor angeschlossen)')),
    ...(['A', 'B', 'C', 'Z'] as RotaryAxis[]).map((a) => h('option', { value: a, selected: r.axis === a }, t('{axis} (eigene Achse)', { axis: a }))),
  );
  row(t('Achse'), axis, t('Wo der Rotary an der Steuerung hängt'));
  const perRevLabel = h('span', {});
  const perRev = numField(() => r.perRev, (v) => (r.perRev = v), t('Achsweg, den die Steuerung für eine volle Umdrehung der Walze bzw. des Futters fährt'));
  rows.push(h('label', {}, perRevLabel), perRev);
  const [rollerLab, rollerEl] = row(t('Walzendurchmesser (mm)'), numField(() => r.rollerDiam, (v) => (r.rollerDiam = v)), t('Durchmesser der angetriebenen Walze'));
  const objDiam = numField(() => r.objectDiam, (v) => ((r.objectDiam = v), (circ.value = dec((Math.PI * v).toFixed(2)))), t('Am breitesten Punkt der Gravur messen'));
  row(t('Objektdurchmesser (mm)'), objDiam);
  const circ = numInput('', (v) => v > 0 && ((r.objectDiam = v / Math.PI), (objDiam.value = dec(r.objectDiam.toFixed(2))), update()), t('Umfang statt Durchmesser eingeben, z. B. mit einem Maßband gemessen'));
  circ.value = dec((Math.PI * r.objectDiam).toFixed(2));
  row(t('Objektumfang (mm)'), circ);
  const taper = h('input', { type: 'checkbox', checked: r.taper, onchange: (e: Event) => ((r.taper = (e.target as HTMLInputElement).checked), update()) });
  row(t('Konisches Objekt'), h('span', {}, taper), t('Für Becher und andere Objekte, die zu einem Ende dünner werden: die Gravur bleibt überall maßhaltig'));
  const taperRows = [
    ...row(t('Durchmesser am linken Rand (mm)'), numField(() => r.taperLeft, (v) => (r.taperLeft = v)), t('Durchmesser des Objekts dort, wo der Job links beginnt (kleinstes X); mit dem Rahmen anfahren und messen')),
    ...row(t('Durchmesser am rechten Rand (mm)'), numField(() => r.taperRight, (v) => (r.taperRight = v)), t('Durchmesser des Objekts dort, wo der Job rechts endet (größtes X)')),
  ];
  const taperNote = h('div', { class: 'note' }, t('Konisch: Das Objekt so unterlegen, dass seine Oberseite waagerecht liegt. Die Mitte des Jobs in Y bleibt eine gerade Linie, nach oben und unten wird zum dünnen Ende hin stärker gedreht. Bei Walzen wird angenommen, dass das Objekt am dickeren Ende aufliegt. Ändert sich der Job, die Durchmesser an den neuen Rändern messen.'));
  const mirror = h('input', { type: 'checkbox', checked: r.mirror, onchange: (e: Event) => ((r.mirror = (e.target as HTMLInputElement).checked), update()) });
  row(t('Drehrichtung umkehren'), h('span', {}, mirror), t('Wenn die Gravur gespiegelt herauskommt'));
  const info = h('div', { class: 'note' });
  const testNote = h('div', { class: 'note' });
  const testBtn = h('button', {
    class: 'btn',
    title: t('Das Objekt mit den eingegebenen Werten genau einmal herumdrehen'),
    onclick: () => {
      const why = runBlocker();
      if (why) return void (testNote.textContent = why);
      for (const l of rotaryTestLines({ ...target, rotary: { ...r, enabled: true } })) machine.send(l);
      testNote.textContent = t('Das Objekt sollte sich jetzt genau einmal drehen. Dreht es zu weit oder zu kurz, den Achsweg pro Umdrehung im gleichen Verhältnis anpassen.');
    },
  }, t('Testdrehung')) as HTMLButtonElement;
  const update = () => {
    const deg = r.axis !== 'Y' && r.axis !== 'Z';
    perRevLabel.textContent = deg ? t('Achsweg pro Umdrehung (meist 360°)') : t('Achsweg pro Umdrehung (mm)');
    rollerLab.hidden = rollerEl.hidden = r.kind !== 'roller';
    for (const el of taperRows) el.hidden = !r.taper;
    taperNote.hidden = !r.taper;
    const c = rotaryCirc(r);
    const k = c > 0 ? r.perRev / c : 0;
    info.textContent =
      t('1 mm auf dem Objekt = {k} {unit} auf Achse {axis}.', { k: k.toFixed(4), unit: deg ? '°' : 'mm', axis: r.axis }) +
      ' ' +
      (r.axis === 'Y'
        ? t('Am Y-Anschluss: Soft-Limits bzw. Endschalter der Y-Achse dürfen nicht stören, und nicht referenzieren, solange der Rotary steckt.')
        : t('Eigene Achse: Sie muss in der Steuerung eingerichtet sein (bei FluidNC in der config.yaml). KizamuBeam setzt zu Beginn jedes Jobs die aktuelle Stellung mit G92 auf 0.'));
  };
  update();
  const dlg = h('dialog', { class: 'device-dialog' },
    h('h3', {}, t('Drehachse: {name}', { name: target.name })),
    h('div', { class: 'form' }, ...rows),
    info,
    taperNote,
    h('div', { class: 'note' }, t('Die Y-Richtung des Entwurfs wird zur Umfangsrichtung des Objekts. Den Laserkopf vor dem Start über die höchste Stelle des Objekts stellen und fokussieren; als Startpunkt eignet sich „Aktuelle Position“.')),
    h('div', { class: 'conn-row' }, testBtn),
    testNote,
    h('div', { class: 'dialog-buttons' },
      h('button', { class: 'btn', onclick: () => dlg.close() }, t('Abbrechen')),
      h('button', {
        class: 'btn primary',
        onclick: () => {
          (document.activeElement as HTMLElement | null)?.blur();
          if (deviceEditBlocked()) return;
          target.rotary = { ...r };
          deviceChanged();
          dlg.close();
        },
      }, t('Übernehmen')),
    ),
  );
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('keydown', (e) => e.stopPropagation());
  document.body.append(dlg);
  dlg.showModal();
}
