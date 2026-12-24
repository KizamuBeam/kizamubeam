// Move tab: jogging, click-to-move, positions, and the frame view row it shares with the Laser tab.
import { type Editor } from '../editor';
import { anchorOf, jogHoldLines, jogHoldSupported, jogLines, moveLines, posShift, rotaryOn, zJogLines } from '../gcode';
import { dec, t } from '../i18n';
import { fireControls } from '../fireUi';
import { fireLockMessage } from '../fire';
import { h, numInput } from '../dom';
import { machine } from '../machine';
import { macroRow, macroRunning, onMacroChange } from '../macroUi';
import { openDeviceDialog } from './deviceDialog';
import { device, deviceChanged, deviceListeners, fw, isPositionPick, notify, posPickListeners, posPickSpeed, sendAll, togglePositionPick } from './state';

// Zeiger-Modus (#213, Follow-up): Framing und Klickfahrt gemeinsam — Rotpunkt (kompensiert,
// Default) oder Werkzeug (LightBurn-Verhalten + Kollisionsprüfung). Eine Zeile je Panel (Laser
// und Verschieben), beide zeigen denselben Stand. Sichtbar nur mit aktivem Offset.
export function buildFrameViewRow() {
  const pointerB = h('button', {
    class: 'btn small', title: t('Framing und Positionieren mit dem Rotpunkt (kompensiert, zeigt den echten Laserbereich)'),
    onclick: () => ((device.frameView = 'pointer'), deviceChanged()),
  }, t('Rotpunkt')) as HTMLButtonElement;
  const toolB = h('button', {
    class: 'btn small', title: t('Framing und Positionieren mit dem Werkzeuglaser (wie LightBurn, zugleich Prüfung, ob der Kopf nirgends anstößt)'),
    onclick: () => ((device.frameView = 'tool'), deviceChanged()),
  }, t('Werkzeug')) as HTMLButtonElement;
  const row = h('div', { class: 'conn-row frame-view' },
    h('label', {}, t('Positionieren mit')), pointerB, toolB);
  const update = () => {
    pointerB.classList.toggle('cur', device.frameView !== 'tool');
    toolB.classList.toggle('cur', device.frameView === 'tool');
    row.hidden = !device.pointerOffset?.enabled;
  };
  deviceListeners.add(update);
  update();
  return { row, pointerB, toolB };
}

// ---------- Verschieben ----------

export function moveTab(ed: Editor): HTMLElement {
  const root = h('div', { class: 'move-tab' });
  const st = { step: 10, speed: 3000 };
  const jog = (dx: number, dy: number) => {
    if (!machine.connected) return notify(t('Nicht verbunden.'), true);
    for (const l of jogLines(device, dx * st.step, dy * st.step, st.speed)) machine.send(l, false, { fireMotion: true });
  };
  const pad = h('div', { class: 'jog' });
  const arrows: [number, number, string][] = [
    [-1, 1, '↖'], [0, 1, '↑'], [1, 1, '↗'],
    [-1, 0, '←'], [0, 0, '⌖'], [1, 0, '→'],
    [-1, -1, '↙'], [0, -1, '↓'], [1, -1, '↘'],
  ];
  for (const [dx, dy, label] of arrows) {
    const b = h('button', {
      class: 'btn',
      title: dx || dy ? t('{step} mm verfahren', { step: st.step }) : t('Zum Nullpunkt fahren'),
      onclick: () => (dx || dy ? jog(dx, dy) : sendAll(moveLines(device, 'X0 Y0'), { fireMotion: true })),
    }, label) as HTMLButtonElement;
    // Hold-to-Jog (#10): Halten fährt (nur $J-Firmwares), Loslassen stoppt per Jog-Cancel.
    // Sonst und bei kurzem Klick bleibt es beim Einzelschritt (heutiges Verhalten).
    if (dx || dy) {
      let timer = 0;
      let held = false;
      let suppress = false;
      const stop = () => {
        if (timer) { clearTimeout(timer); timer = 0; }
        if (held) { held = false; b.classList.remove('held'); void machine.realtime(0x85); suppress = true; }
      };
      b.onpointerdown = (e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        if (!jogHoldSupported(device) || !machine.connected) return;
        timer = window.setTimeout(() => {
          timer = 0; held = true; b.classList.add('held');
          for (const l of jogHoldLines(device, dx * st.step, dy * st.step, st.speed)) machine.send(l, false, { fireMotion: true });
        }, 250);
      };
      b.onpointerup = stop;
      b.onpointercancel = stop;
      b.onpointerleave = () => { if (held) stop(); else if (timer) { clearTimeout(timer); timer = 0; } };
      b.addEventListener('click', (e) => { if (suppress) { suppress = false; e.stopImmediatePropagation(); } }, true);
    }
    pad.append(b);
  }
  const stepSel = h('select', { onchange: (e: Event) => (st.step = Number((e.target as HTMLSelectElement).value)) },
    ...[0.1, 1, 5, 10, 50, 100].map((v) => h('option', { value: String(v), selected: v === st.step }, `${dec(String(v))} mm`)),
  );
  const speed = numInput('', (v) => v > 0 && (st.speed = v), t('Geschwindigkeit in mm/min'));
  speed.value = String(st.speed);
  const pos = h('div', { class: 'move-pos' });
  const toSelection = () => {
    const b = ed.selBounds();
    if (!b) return notify(t('Keine Auswahl.'), true);
    const box = { x0: b.x, y0: ed.doc.bed.h - b.y - b.h, x1: b.x + b.w, y1: ed.doc.bed.h - b.y };
    const a = anchorOf(box, device.jobOrigin);
    // Zeiger-Modus (#213): Je nach Stellung landet Rotpunkt oder Werkzeug auf der Auswahl.
    const po = posShift(device);
    sendAll(moveLines(device, `X${(a.x - po.x).toFixed(3)} Y${(a.y - po.y).toFixed(3)}`));
  };
  // Laser zur Klickposition: teilt sich den Zustand mit dem Toolbar-Knopf (linke Leiste).
  posPickSpeed.set(ed, () => st.speed);
  const clickB = h('button', {
    class: 'btn', title: t('Danach fährt jeder Klick auf die Arbeitsfläche den Laser dorthin (Esc beendet)'),
    onclick: () => togglePositionPick(ed),
  }, t('Laser zur Klickposition')) as HTMLButtonElement;
  const syncClickB = () => clickB.classList.toggle('on', isPositionPick(ed));
  if (!posPickListeners.get(ed)) posPickListeners.set(ed, new Set());
  posPickListeners.get(ed)!.add(syncClickB);
  syncClickB();
  const modeRow = buildFrameViewRow().row;
  const setO = h('button', { class: 'btn', title: t('Werkstück-Nullpunkt an die aktuelle Position legen'), onclick: () => machine.send(fw().setOrigin) }, t('Ursprung hier setzen')) as HTMLButtonElement;
  const clearO = h('button', { class: 'btn', title: t('Werkstück-Nullpunkt auf den Maschinen-Nullpunkt zurücksetzen'), onclick: () => fw().clearOrigin && machine.send(fw().clearOrigin!) }, t('Ursprung löschen')) as HTMLButtonElement;
  const unlock = h('button', { class: 'btn', title: t('Alarm aufheben'), onclick: () => fw().unlock && machine.send(fw().unlock!) }, t('Entsperren')) as HTMLButtonElement;
  // Z (nur mit motorischer Z-Achse): eigene Schrittweite/Geschwindigkeit, strenge Gates, kein Fokusbezug
  const zst = { step: 0.1, speed: 60 };
  const zKnown = () => {
    const p = machine.status.wpos;
    return !!p && Number.isFinite(p[2]);
  };
  const zBlocker = (): string | null => {
    if (machine.fire.locked) return fireLockMessage();
    if (!machine.connected || machine.running) return t('Nicht verbunden oder Maschine beschäftigt.');
    if (device.fw !== 'marlin' && machine.status.state !== 'Idle') return t('Z-Jog nur bei Stillstand (Idle).');
    if (!zKnown()) return t('Position unbekannt. Auf eine gültige Positionsmeldung warten.');
    if ((device.zJogStrict ?? true) && !machine.homed) return t('Z-Achse noch nicht referenziert. Erst eine Referenzfahrt ausführen — oder in den Geräteeinstellungen „Z-Jog nur nach Referenzfahrt“ ausschalten.');
    if (rotaryOn(device) && device.rotary.axis === 'Z') return t('Drehachse auf Z: Z-Jog ist im Drehachsenmodus blockiert.');
    if (!(zst.step > 0) || !(zst.speed >= 1)) return t('Positive Schrittweite und Geschwindigkeit (mindestens 1 mm/min) eingeben.');
    return null;
  };
  const zJog = (dir: 1 | -1) => {
    const why = zBlocker();
    if (why) return notify(why, true);
    for (const l of zJogLines(device, dir * zst.step, zst.speed)) machine.send(l);
  };
  const zStepSel = h('select', { onchange: (e: Event) => (zst.step = Number((e.target as HTMLSelectElement).value)) },
    ...[0.1, 0.5, 1, 5].map((v) => h('option', { value: String(v), selected: v === zst.step }, `${dec(String(v))} mm`)),
  );
  const zSpeed = numInput('', (v) => v > 0 && (zst.speed = v), t('Geschwindigkeit in mm/min'));
  zSpeed.value = String(zst.speed);
  const zMinus = h('button', { class: 'btn', title: t('Negative Steuerungsrichtung Z verfahren'), onclick: () => zJog(-1) }, 'Z−') as HTMLButtonElement;
  const zPlus = h('button', { class: 'btn', title: t('Positive Steuerungsrichtung Z verfahren'), onclick: () => zJog(1) }, 'Z+') as HTMLButtonElement;
  const zSection = h('div', { class: 'move-row' }, zMinus, zPlus,
    h('div', { class: 'form move-form' },
      h('label', {}, t('Schritt')), zStepSel,
      h('label', {}, 'mm/min'), zSpeed,
    ),
  );
  const zNote = h('div', { class: 'note' }, t('Z+/Z− verfahren die Achse in Steuerungsrichtung (unabhängig von „Z+ fährt Richtung Material“). Freiraum prüfen. Hinweis Kopfkamera: Nach einer Z-Fahrt stimmt der Maßstab des Kamera-Overlays nicht mehr.'));
  const fire = fireControls(() => device, () => openDeviceDialog(ed, device, undefined, 'fire'));
  const macros = macroRow(() => device, (id) => openDeviceDialog(ed, device, undefined, 'macros', id), (m, e) => notify(m, e));
  root.append(
    pos,
    h('div', { class: 'move-row' }, pad,
      h('div', { class: 'form move-form' },
        h('label', {}, t('Schritt')), stepSel,
        h('label', {}, 'mm/min'), speed,
      ),
    ),
    zSection,
    zNote,
    h('div', { class: 'move-buttons' },
      setO,
      clearO,
      h('button', { class: 'btn', title: t('Laser zum Job-Ursprung der Auswahl fahren (absolute Koordinaten)'), onclick: toSelection }, t('Laser zur Auswahl')),
      clickB,
      unlock,
    ),
    macros.root,
    fire.root,
    modeRow,
  );
  const refresh = () => {
    const s = machine.status;
    pos.textContent = machine.connected && s.wpos
      ? t('Position X {x}  Y {y} mm', { x: dec(s.wpos[0].toFixed(2)), y: dec(s.wpos[1].toFixed(2)) }) + (device.zAxis && Number.isFinite(s.wpos[2]) ? `  Z ${dec(s.wpos[2].toFixed(2))}` : '') + (s.mpos && (Math.abs(s.mpos[0] - s.wpos[0]) > 1e-3 || Math.abs(s.mpos[1] - s.wpos[1]) > 1e-3) ? t(' (Maschine {x} / {y})', { x: dec(s.mpos[0].toFixed(2)), y: dec(s.mpos[1].toFixed(2)) }) : '')
      : t('Nicht verbunden');
    const macroBusy = macroRunning();
    root.querySelectorAll('button').forEach((b) => {
      if (fire.root.contains(b) || macros.root.contains(b)) return;
      if (macroBusy) { b.disabled = true; return; }
      if (pad.contains(b)) {
        // Jog-Pad bleibt während aktiven Testfeuers bedienbar (Laser bleibt an);
        // nach Stopp ohne Bestätigung am Gerät (unknown) bleibt es gesperrt.
        b.disabled = !machine.connected || machine.running || (machine.fire.locked && machine.fire.state === 'unknown');
        return;
      }
      b.disabled = !machine.connected || machine.running || machine.fire.locked;
    });
    zSection.hidden = !device.zAxis;
    zNote.hidden = !device.zAxis;
    const zWhy = device.zAxis ? zBlocker() : null;
    zMinus.disabled = zPlus.disabled = !machine.connected || machine.running || !!zWhy || macroBusy;
    // Der Zeiger-Modus ist kein Fahrbefehl und bleibt immer verstellbar.
    modeRow.querySelectorAll('button').forEach((b) => ((b as HTMLButtonElement).disabled = false));
    syncClickB();
    if (!fw().clearOrigin) clearO.disabled = true;
    if (!fw().unlock) unlock.disabled = true;
    fire.refresh();
    macros.refresh();
  };
  machine.on((e) => e.type !== 'line' && refresh());
  onMacroChange(refresh);
  deviceListeners.add(refresh);
  refresh();
  return root;
}
