// Device settings dialog.
import { Device, FIRMWARES, FinishMode, Firmware, LaserModule, LaserType, RuidaLaser, RuidaMagic, RuidaOrigin, SCAN_OFFSET_MAX, SCAN_OFFSET_MAX_ROWS, fwLabel, originLabel, rotaryOn, LASER_TYPES } from '../gcode';
import { type Editor } from '../editor';
import { confirmAsync } from '../confirmDialog';
import { dec, lang, t, tBackend } from '../i18n';
import { driverSettingValues, pluginText } from '../plugins/manifest';
import { energyDraft } from '../energy';
import { energySettingsRows, saveEnergySettings } from '../energyUi';
import { escapeXml, h, numInput, setTrustedSvg, speedInput } from '../dom';
import { fireSettings } from '../fireUi';
import { forgetHost, openHostDiscovery, openPairDialog, pairedHost } from '../remote';
import { getPluginDriver, pluginDrivers } from '../plugins/registry';
import { getTypography, groupFactor, onTypographyChange, resolveTypography } from '../uiTypography';
import { isTauri, machine, usbLabel } from '../machine';
import { laserTypeLabel } from '../packsDialog';
import { macroSettings } from '../macroUi';
import { speedUnitLabel } from '../units';
import { openRotaryDialog } from './rotaryDialog';
import { openNetDiscovery } from './netDiscoveryDialog';
import { candidatePatch } from '../netDiscovery';
import { applyBed, device, deviceChanged, deviceEditBlocked } from './state';

// ---------- Geräteeinstellungen ----------

// Merkt sich den zuletzt geöffneten Tab des Einstellungsdialogs (nur UI-Zustand).
let lastDeviceTab = 0;

/** Einstellungen eines Geräts bearbeiten (ohne Angabe: das gewählte) */
export function openDeviceDialog(ed: Editor, target: Device = device, onDone?: () => void, initialSection?: 'fire' | 'macros', focusMacro?: string) {
  if (deviceEditBlocked()) return;
  const d = { ...target, energy: energyDraft(target.energy) };
  // Eigene Kopie der Scan-Versatz-Tabelle: „Abbrechen“ darf das Gerät nicht ändern
  if (target.scanOffset) d.scanOffset = { enabled: target.scanOffset.enabled, rows: target.scanOffset.rows.map((r) => ({ ...r })) };
  const bed = { w: d.bedW, h: d.bedH };
  const isCurrent = target === device;
  // FR #235: Tabs statt Scroll-Liste — gleiche Felder, gleiche Speicherung, nur sortiert.
  const tabs: { label: string; rows: (HTMLElement | string)[] }[] = [];
  let rows: (HTMLElement | string)[] = [];
  const newTab = (label: string) => {
    rows = [];
    tabs.push({ label, rows });
  };
  const num = (label: string, get: () => number, set: (v: number) => void, title?: string) => {
    const el = numInput('', (v) => v > 0 && set(v), title);
    el.value = String(get());
    rows.push(h('label', { title }, label), el);
    return el;
  };
  const text = (label: string, get: () => string, set: (v: string) => void) => {
    const el = h('input', { type: 'text', value: get(), oninput: (e: Event) => set((e.target as HTMLInputElement).value) }) as HTMLInputElement;
    rows.push(h('label', {}, label), el);
  };
  const bool = (label: string, get: () => boolean, set: (v: boolean) => void, title?: string) => {
    const el = h('input', { type: 'checkbox', checked: get(), onchange: (e: Event) => set((e.target as HTMLInputElement).checked) });
    rows.push(h('label', { title }, label), h('span', {}, el));
  };
  const head = (txt: string) => {
    const el = h('div', { class: 'sub' }, txt);
    rows.push(el);
    return el;
  };
  /** Zahleneingabe mit 0-Sinn (leer/0/ungültig = unset = heutiges Verhalten), optional gedeckelt */
  const optNum = (label: string, get: () => number | undefined, set: (v: number | undefined) => void, title?: string, max?: number) => {
    const el = numInput('', (v) => set(!Number.isFinite(v) || v <= 0 ? undefined : max === undefined ? v : Math.min(v, max)), title);
    el.value = get() === undefined ? '' : String(get());
    rows.push(h('label', { title }, label), el);
    return el;
  };
  const ruidaEls: HTMLElement[] = [];
  const nonRuidaEls: HTMLElement[] = [];
  newTab(t('Allgemein'));
  text(t('Name'), () => d.name, (v) => (d.name = v));
  text(t('Dateiname für Controller-Uploads'), () => d.uploadName ?? '', (v) => (d.uploadName = v.trim() || undefined));
  bool(t('Dateiname hochzählen'), () => d.uploadIncrement ?? false, (v) => (d.uploadIncrement = v), t('Pro Upload _2, _3 … anhängen (braucht eine Ziffer im Namen). Aus = überschreiben wie bisher.'));
  bool(t('Start sperren'), () => d.startLocked ?? false, (v) => (d.startLocked = v), t('Start- und Rahmen-Buttons bleiben gesperrt, bis die Sperre hier aufgehoben wird.'));
  const sMaxRef: { el?: HTMLInputElement; lab?: HTMLElement } = {};
  const fwSel = h('select', {
    onchange: (e: Event) => {
      const old = FIRMWARES[d.fw];
      d.fw = (e.target as HTMLSelectElement).value as Firmware;
      // Leistungsskala mitziehen, wenn sie noch dem Standard der alten Firmware entsprach
      if (d.sMax === old.sMax && sMaxRef.el) ((d.sMax = FIRMWARES[d.fw].sMax), (sMaxRef.el.value = String(d.sMax)));
      readBtn.disabled = !canRead();
      syncFw();
    },
  }, ...(Object.keys(FIRMWARES) as Firmware[]).map((k) => h('option', { value: k, selected: k === d.fw }, fwLabel(k)))) as HTMLSelectElement;
  rows.push(h('label', {}, t('Steuerung (Firmware)')), fwSel);
  const bw = num(t('Breite (mm)'), () => bed.w, (v) => (bed.w = v), t('Arbeitsbereich X'));
  const bh = num(t('Höhe (mm)'), () => bed.h, (v) => (bed.h = v), t('Arbeitsbereich Y'));
  {
    const title = t('GRBL $30 bzw. FluidNC speed_map (meist 1000), Marlin meist 255, Smoothieware 1');
    const lab = h('label', { title }, t('S-Wert für 100 %'));
    const el = numInput('', (v) => v > 0 && (d.sMax = v), title);
    el.value = String(d.sMax);
    rows.push(lab, el);
    sMaxRef.el = el;
    sMaxRef.lab = lab;
    nonRuidaEls.push(lab, el);
  }
  {
    // #681: controllers with their zero in another corner (e.g. limit switches rear left) stay as they are
    const title = t('Ecke, in der die Steuerung X0 Y0 hat (meist dort, wo die Referenzfahrt endet). KizamuBeam spiegelt Aufträge, Rahmen, Joggen und die gemeldete Position passend dazu; die Einstellungen der Steuerung bleiben unverändert.');
    const lab = h('label', { title }, t('Nullpunkt der Steuerung'));
    const cur = d.origin ?? 'bottom-left';
    const sel = h('select', { title, onchange: (e: Event) => {
      const v = (e.target as HTMLSelectElement).value as RuidaOrigin;
      d.origin = v === 'bottom-left' ? undefined : v;
    } },
      h('option', { value: 'bottom-left', selected: cur === 'bottom-left' }, t('Vorne links (Standard)')),
      ...(['top-left', 'top-right', 'bottom-right'] as RuidaOrigin[]).map((o) => h('option', { value: o, selected: cur === o }, originLabel(o))),
    );
    rows.push(lab, sel);
    nonRuidaEls.push(lab, sel);
  }
  {
    const ruidaHead = head('Ruida DSP');
    const origLab = h('label', { title: t('Ecke des Arbeitsbereichs, in der die Ruida-Steuerung ihren Maschinennullpunkt (0, 0) hat') }, t('Maschinennullpunkt'));
    const origSel = h('select', { onchange: (e: Event) => (d.ruidaOrigin = (e.target as HTMLSelectElement).value as RuidaOrigin) },
      h('option', { value: 'top-right', selected: (d.ruidaOrigin ?? 'top-right') === 'top-right' }, t('Hinten rechts (Standard)')),
      h('option', { value: 'top-left', selected: d.ruidaOrigin === 'top-left' }, t('Hinten links')),
      h('option', { value: 'bottom-left', selected: d.ruidaOrigin === 'bottom-left' }, t('Vorne links')),
      h('option', { value: 'bottom-right', selected: d.ruidaOrigin === 'bottom-right' }, t('Vorne rechts')),
    );
    const magicLab = h('label', { title: t('Byte-Verschleierung für .rd-Dateien und Direktverbindung (meist 0x88 für RDC6442/RDC6445)') }, t('Paket-Codierung (Magic)'));
    const magicSel = h('select', { onchange: (e: Event) => (d.ruidaMagic = (e.target as HTMLSelectElement).value as RuidaMagic) },
      h('option', { value: 'auto', selected: (d.ruidaMagic ?? '88') === 'auto' }, t('Automatisch erkennen')),
      h('option', { value: '88', selected: (d.ruidaMagic ?? '88') === '88' }, '0x88 (RDC6442 / RDC6445)'),
      h('option', { value: '11', selected: d.ruidaMagic === '11' }, '0x11 (RDC6342G / 634XG)'),
      h('option', { value: '38', selected: d.ruidaMagic === '38' }, '0x38 (RDL9635)'),
    );
    const laserLab = h('label', { title: t('Welche Laserröhre im Auftrag angesteuert wird') }, t('Laserröhre'));
    const laserSel = h('select', { onchange: (e: Event) => (d.ruidaLaser = (e.target as HTMLSelectElement).value as RuidaLaser) },
      h('option', { value: '1', selected: (d.ruidaLaser ?? '1') === '1' }, t('Laser 1')),
      h('option', { value: '2', selected: d.ruidaLaser === '2' }, t('Laser 2')),
      h('option', { value: 'both', selected: d.ruidaLaser === 'both' }, t('Laser 1 + 2')),
    );
    const ruidaNote = h('div', { class: 'note wide' }, t('Ruida-Direktsteuerung ist experimentell: Vor dem ersten Auftrag Fahrtrichtungen, Nullpunkt und Rahmen prüfen. Für den Dateiexport über RDWorks oder USB-Stick genügt „.rd speichern“.'));
    rows.push(origLab, origSel, magicLab, magicSel, laserLab, laserSel, ruidaNote);
    ruidaEls.push(ruidaHead, origLab, origSel, magicLab, magicSel, laserLab, laserSel, ruidaNote);
  }
  // Driver plugin (#616): which one, its port defaults and the laser lock
  const driverEls: HTMLElement[] = [];
  /** Shows the USB choice when the driver speaks USB; set on the connection tab */
  let syncUsb = () => {};
  /** Choose a driver plugin as if picked in the list (network search) */
  let pickDriver = (_id: string, _port?: number) => {};
  const syncDriver = (() => {
    const drvHead = head(t('Treiber-Plugin'));
    const drivers = pluginDrivers();
    const drvLab = h('label', { title: t('Treiber-Plugins kommen als Erweiterung (Erweiterungen-Fenster).') }, t('Treiber'));
    const drvSel = h('select', {
      onchange: (e: Event) => {
        d.driver = (e.target as HTMLSelectElement).value || undefined;
        const tr = getPluginDriver(d.driver)?.manifest.driver?.transport;
        if (tr?.baud) ((d.baud = tr.baud), (baudIn.value = String(tr.baud)));
        if (tr?.port) ((d.tcpPort = tr.port), (portIn2.value = String(tr.port)));
        // A different driver is a different program: its unlock and settings don't carry over
        d.driverLaser = undefined;
        d.driverSettings = undefined;
        syncDriver();
      },
    },
      h('option', { value: '', selected: !d.driver }, t('– wählen –')),
      ...drivers.map((x) => h('option', { value: x.id, selected: x.id === d.driver }, `${x.name} (${x.pack.name})`)),
    ) as HTMLSelectElement;
    if (d.driver && !drivers.some((x) => x.id === d.driver)) drvSel.append(h('option', { value: d.driver, selected: true }, t('{id} (nicht installiert)', { id: d.driver })));
    pickDriver = (id, port) => {
      // A driver installed from the search after this dialog opened isn't in the list yet
      const x = getPluginDriver(id);
      if (![...drvSel.options].some((o) => o.value === id)) drvSel.append(h('option', { value: id }, x ? `${x.name} (${x.pack.name})` : id));
      if (drvSel.value !== id) ((drvSel.value = id), drvSel.dispatchEvent(new Event('change')));
      if (port) portIn2.value = String((d.tcpPort = port));
    };
    const baudLab2 = h('label', {}, t('Baudrate'));
    const baudIn = numInput('', (v) => v >= 300 && v <= 4_000_000 && (d.baud = Math.round(v)));
    baudIn.value = String(d.baud);
    const portLab2 = h('label', { title: t('Port der Steuerung im Netzwerk (TCP oder UDP, je nach Treiber)') }, t('Netzwerk-Port'));
    const portIn2 = numInput('', (v) => v > 0 && v <= 65535 && (d.tcpPort = Math.round(v)));
    portIn2.value = String(d.tcpPort);
    const laserLab2 = h('label', { title: t('Ohne Freigabe sind Verbinden, Fahren und Rahmen möglich, aber keine Jobs mit Laserleistung.') }, t('Laser freigeben'));
    const laserBox = h('input', {
      type: 'checkbox',
      checked: d.driverLaser === true,
      onchange: async () => {
        if (!laserBox.checked) return void (d.driverLaser = undefined);
        laserBox.checked = false;
        const ok = await confirmAsync(
          t('⚠ Achtung') + '\n\n' +
          (getPluginDriver(d.driver)?.verified
            ? t('Dieses Treiber-Plugin ist experimentell und wurde noch nicht an einer Maschine getestet. Ein fehlerhafter Treiber kann den Laser mit falscher Leistung oder an der falschen Stelle feuern.')
            : t('Dieses Treiber-Plugin stammt nicht aus dem signierten Katalog. Ein fehlerhafter Treiber kann den Laser mit falscher Leistung oder an der falschen Stelle feuern.')) + '\n\n' +
          t('Nur freigeben, wenn du dem Autor vertraust, und den ersten Job mit wenig Leistung und Blick auf die Maschine testen.') + '\n\n' +
          t('Laser für dieses Gerät freigeben?'),
          { focus: 'cancel' },
        );
        if (ok) ((laserBox.checked = true), (d.driverLaser = true));
      },
    }) as HTMLInputElement;
    const state = h('div', { class: 'note wide' });
    // The driver's own device settings (manifest driver.settings), rebuilt when the driver changes
    const settingsBox = h('div', { class: 'wide', style: 'display:grid;grid-template-columns:max-content 1fr;gap:6px 10px;align-items:center' });
    const buildSettings = () => {
      settingsBox.replaceChildren();
      const m = getPluginDriver(d.driver)?.manifest;
      const spec = m?.driver?.settings ?? [];
      if (!m || !spec.length) return;
      const vals = driverSettingValues(spec, d.driverSettings);
      const txt = (key: string) => pluginText(m.texts, lang, key) ?? key;
      const set = (key: string, v: number | string | boolean) => (d.driverSettings = { ...driverSettingValues(spec, d.driverSettings), [key]: v });
      for (const p of spec) {
        let el: HTMLElement;
        if (p.type === 'bool') el = h('input', { type: 'checkbox', checked: vals[p.key] === true, onchange: (e: Event) => set(p.key, (e.target as HTMLInputElement).checked) });
        else if (p.type === 'enum')
          el = h('select', { onchange: (e: Event) => set(p.key, (e.target as HTMLSelectElement).value) }, ...p.options.map(([k, label]) => h('option', { value: k, selected: vals[p.key] === k }, txt(label))));
        else if ('min' in p) {
          const lo = p.min, hi = p.max;
          el = numInput('', (v) => v >= lo && v <= hi && set(p.key, p.type === 'int' ? Math.round(v) : v));
          (el as HTMLInputElement).value = String(vals[p.key]);
        } else continue;
        settingsBox.append(h('label', {}, txt(p.label)), el);
      }
    };
    rows.push(drvLab, drvSel, baudLab2, baudIn, portLab2, portIn2, settingsBox, laserLab2, laserBox, state);
    driverEls.push(drvHead, drvLab, drvSel, baudLab2, baudIn, portLab2, portIn2, settingsBox, laserLab2, laserBox, state);
    return () => {
      syncUsb();
      const plugin = d.fw === 'plugin';
      const drv = getPluginDriver(d.driver);
      for (const el of driverEls) el.hidden = !plugin;
      if (!plugin) return;
      buildSettings();
      settingsBox.hidden = !settingsBox.childElementCount;
      const verified = drv?.verified ?? false;
      // Experimental drivers (not yet tested on hardware) need the unlock even from the signed catalog
      const experimental = !!drv?.manifest.driver?.experimental;
      laserLab2.hidden = laserBox.hidden = !drv || (verified && !experimental);
      state.textContent = !drivers.length
        ? t('Kein Treiber-Plugin installiert. Treiber kommen als Erweiterung (Erweiterungen-Fenster).')
        : !drv
          ? t('Bitte einen Treiber wählen.')
          : experimental
            ? d.driverLaser
              ? t('Experimenteller Treiber, noch nicht an der Maschine getestet. Der Laser ist für dieses Gerät freigegeben.')
              : t('Experimenteller Treiber, noch nicht an der Maschine getestet. Bis zur Freigabe sind nur Verbinden, Fahren und Rahmen möglich.')
            : verified
              ? t('Aus dem signierten Katalog: Der Laser ist freigegeben.')
              : d.driverLaser
                ? t('Nicht aus dem signierten Katalog. Der Laser ist für dieses Gerät freigegeben.')
                : t('Nicht aus dem signierten Katalog. Bis zur Freigabe sind nur Verbinden, Fahren und Rahmen möglich.');
    };
  })();
  head(t('Lasermodul'));
  {
    const laserTip = t('Nur zur Information, z. B. für passende Materialeinstellungen; ändert den G-Code nicht');
    const setLaser = (patch: Partial<LaserModule>) => {
      const m: LaserModule = { ...d.laser, ...patch };
      for (const k of Object.keys(m) as (keyof LaserModule)[]) if (m[k] === undefined) delete m[k];
      d.laser = Object.keys(m).length ? m : undefined;
    };
    rows.push(h('label', { title: laserTip }, t('Art')), h('select', { onchange: (e: Event) => setLaser({ type: ((e.target as HTMLSelectElement).value || undefined) as LaserType | undefined }) },
      h('option', { value: '', selected: !d.laser?.type }, t('unbekannt')),
      ...LASER_TYPES.map((k) => h('option', { value: k, selected: d.laser?.type === k }, laserTypeLabel(k))),
    ));
    const opt = (label: string, get: () => number | undefined, set: (v: number | undefined) => void) => {
      const el = h('input', { type: 'text', inputmode: 'decimal', value: String(get() ?? ''), placeholder: t('unbekannt'), oninput: (e: Event) => {
        const v = parseFloat((e.target as HTMLInputElement).value.replace(/,/g, '.'));
        set(Number.isFinite(v) && v > 0 ? v : undefined);
      } });
      rows.push(h('label', { title: laserTip }, label), el);
    };
    opt(t('Optische Leistung (W)'), () => d.laser?.power, (v) => setLaser({ power: v }));
    opt(t('Wellenlänge (nm)'), () => d.laser?.wavelength, (v) => setLaser({ wavelength: v === undefined ? undefined : Math.round(v) }));
  }
  head(t('Bewegung (für die Zeitschätzung)'));
  const rapid = num(t('Eilgang (mm/min)'), () => d.rapid, (v) => (d.rapid = v));
  const accel = num(t('Beschleunigung (mm/s²)'), () => d.accel, (v) => (d.accel = v));
  optNum(t('Leerfahrt über Leeres (mm/min)'), () => d.whitespaceSpeed, (v) => (d.whitespaceSpeed = v), t('Höhere Verfahrgeschwindigkeit über leeren Bildbereichen (nur GRBL/Marlin/FluidNC). Leer oder 0 = Eilgang wie bisher.'), 100000);
  bool(t('Nach dem Job zurück zum Start'), () => d.returnHome, (v) => (d.returnHome = v));
  {
    const modeLabel = t('Ziel nach dem Job');
    const modeSel = h('select', { onchange: (e: Event) => { d.finishMode = (e.target as HTMLSelectElement).value as FinishMode; syncFinishXY(); } },
      h('option', { value: 'start', selected: (d.finishMode ?? (d.returnHome === false ? 'stay' : 'start')) === 'start' }, t('Zum Laserstart')),
      h('option', { value: 'origin', selected: (d.finishMode ?? '') === 'origin' }, t('Zum Ursprung (0,0)')),
      h('option', { value: 'stay', selected: (d.finishMode ?? (d.returnHome === false ? 'stay' : '')) === 'stay' }, t('Verweilen')),
      h('option', { value: 'custom', selected: (d.finishMode ?? '') === 'custom' }, t('Eigene XY')),
    ) as HTMLSelectElement;
    const xLab = h('label', {}, t('Ziel-X (mm)'));
    const xEl = numInput('', (v) => (d.finishX = Number.isFinite(v) ? v : undefined));
    xEl.value = d.finishX === undefined ? '' : String(d.finishX);
    const yLab = h('label', {}, t('Ziel-Y (mm)'));
    const yEl = numInput('', (v) => (d.finishY = Number.isFinite(v) ? v : undefined));
    yEl.value = d.finishY === undefined ? '' : String(d.finishY);
    const syncFinishXY = () => {
      const show = (d.finishMode ?? (d.returnHome === false ? 'stay' : 'start')) === 'custom';
      for (const el of [xLab, xEl, yLab, yEl]) el.style.display = show ? '' : 'none';
    };
    modeSel.addEventListener('change', syncFinishXY);
    rows.push(h('label', { title: t('Wohin der Kopf nach dem Job fährt (nur Absolut- und Benutzer-Position).') }, modeLabel), modeSel, xLab, xEl, yLab, yEl);
    syncFinishXY();
  }
  {
    const tip = t('Gegen doppelte Kanten beim bidirektionalen Füllen und Bildgravieren: jede Scanzeile wird in ihrer Fahrtrichtung um den Versatz verschoben. Zwischen den Zeilen linear, außerhalb linear fortgesetzt. Schnitte und Linien bleiben unverändert, die Vorschau zeigt den Entwurf ohne Versatz. Der Versatz ist auf ±20 mm begrenzt. Er gilt auch für unidirektionales Füllen: dort verschiebt sich die ganze Füllung gegenüber den Umrissen.');
    head(t('Scan-Versatz'));
    const so = () => (d.scanOffset ??= { enabled: false, rows: [] });
    bool(t('Scan-Versatz anwenden'), () => d.scanOffset?.enabled ?? false, (v) => (so().enabled = v), tip);
    const list = h('div', { class: 'scan-offset' });
    const cell = (value: number, set: (v: number) => void) => {
      // gleiche Grenzen wie Gerätepakete (#637)
      const el = numInput('', (v) => {
        if (!Number.isFinite(v)) return;
        const c = Math.max(-SCAN_OFFSET_MAX, Math.min(SCAN_OFFSET_MAX, v));
        set(c);
        if (c !== v) el.value = String(c);
      });
      el.value = String(value);
      el.style.width = '6em';
      return el;
    };
    const speedCell = (r: { speed: number }) => {
      const el = speedInput('', () => r.speed, (v) => (r.speed = v), t('Geschwindigkeit'));
      el.style.width = '6em';
      return el;
    };
    const render = () => {
      list.textContent = '';
      const rs = d.scanOffset?.rows ?? [];
      rs.forEach((r, i) =>
        list.append(h('div', { class: 'conn-row' },
          speedCell(r), h('span', {}, `${speedUnitLabel()} →`),
          cell(r.offset, (v) => (r.offset = v)), h('span', {}, 'mm'),
          h('button', { class: 'btn small', title: t('Zeile entfernen'), onclick: () => (rs.splice(i, 1), render()) }, '×'),
        )));
      if (rs.length < SCAN_OFFSET_MAX_ROWS) list.append(h('button', {
        class: 'btn small',
        onclick: () => {
          const last = rs[rs.length - 1];
          so().rows.push({ speed: last ? last.speed + 6000 : 6000, offset: last?.offset ?? 0 });
          render();
        },
      }, t('Zeile hinzufügen')));
    };
    render();
    rows.push(h('label', { title: tip }, t('Geschwindigkeit → Versatz')), list);
  }
  head(t('Achsen'));
  bool(t('Motorische Z-Achse vorhanden'), () => d.zAxis, (v) => (d.zAxis = v), t('Layer dürfen den Fokus verschieben (Z-Versatz, tiefer je Durchgang). Z fährt relativ zur Höhe beim Start und am Ende zurück.'));
  optNum(t('Materialhöhe (mm)'), () => d.zMaterial, (v) => (d.zMaterial = v), t('Vertrag für den Z-Verfahrweg: warnt, wenn der Fokus tiefer als das Material fahren würde. 0 oder leer = kein Vertrag.'));
  bool(t('Z+ fährt Richtung Material'), () => d.zFlip, (v) => (d.zFlip = v), t('Einschalten, wenn bei dieser Maschine positive Z-Werte den Tisch anheben oder den Kopf absenken'));
  bool(t('Z-Jog nur nach Referenzfahrt'), () => d.zJogStrict ?? true, (v) => (d.zJogStrict = v), t('Bewegen-Fenster: Z-Tasten bleiben gesperrt, bis einmal referenziert wurde (pro Verbindung). Aus = lax: dann genügt eine bekannte Position.'));
  rows.push(h('label', {}, t('Drehachse')), h('span', {}, h('button', { class: 'btn small', onclick: () => openRotaryDialog() }, t('Drehachse (Rotary) …'))));
  {
    const airHead = head(t('Air Assist & Ausgänge'));
    const airLab = h('label', { title: t('Wird auf Layern mit „Air Assist“ vor dem Lasern gesendet, ausgeschaltet wird mit M9') }, t('Einschalten mit'));
    const airSel = h('select', { onchange: (e: Event) => (d.airCmd = (e.target as HTMLSelectElement).value as Device['airCmd']) },
      h('option', { value: 'M8', selected: d.airCmd !== 'M7' }, t('M8 (Flood, üblich)')),
      h('option', { value: 'M7', selected: d.airCmd === 'M7' }, 'M7 (Mist)'),
    );
    const outsLab = h('label', { title: t('Digitale Ausgänge (user_outputs, M64/M65 P…), die während jedes Jobs an sind, z. B. Absaugung') }, t('Ausgänge im Job'));
    const outsIn = h('input', {
      type: 'text', value: d.jobOutputs.join(', '), placeholder: t('z. B. 0, 1'),
      onchange: (e: Event) => {
        const el = e.target as HTMLInputElement;
        d.jobOutputs = [...new Set(el.value.split(/[\s,;]+/).filter(Boolean).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < 8))];
        el.value = d.jobOutputs.join(', ');
      },
    }) as HTMLInputElement;
    rows.push(airLab, airSel, outsLab, outsIn);
    nonRuidaEls.push(airHead, airLab, airSel, outsLab, outsIn);
  }
  rows.push(h('div', { class: 'note wide' }, t('Startreferenz und Job-Ursprung stehen im Laser-Fenster.')));
  newTab(t('Verbindung|Gerät'));
  const connTcpOpt = h('option', { value: 'tcp', selected: d.conn === 'tcp' }, t('WLAN (Telnet)')) as HTMLOptionElement;
  const connWsOpt = h('option', { value: 'ws', selected: d.conn === 'ws' }, t('WLAN (WebSocket)')) as HTMLOptionElement;
  const connSel: HTMLSelectElement = h('select', { onchange: (e: Event) => (d.conn = (e.target as HTMLSelectElement).value as Device['conn']) },
    h('option', { value: 'serial', selected: d.conn === 'serial' }, t('USB (seriell)')),
    connTcpOpt,
    connWsOpt,
    h('option', { value: 'remote', selected: d.conn === 'remote' }, t('Anderer KizamuBeam (Netzwerk)')),
  ) as HTMLSelectElement;
  const connUsbOpt = h('option', { value: 'usb', selected: d.conn === 'usb' }, t('USB (direkt, Treiber-Plugin)')) as HTMLOptionElement;
  connSel.insertBefore(connUsbOpt, connTcpOpt);
  rows.push(h('label', {}, t('Anschluss')), connSel);
  {
    // USB device of a driver plugin with transport usb (#616): vvvv:pppp[:serial], empty = first matching
    const usbTitle = t('Leer = erstes angeschlossenes Gerät, das der Treiber unterstützt. Mit Seriennummer, wenn mehrere gleiche Geräte angeschlossen sind.');
    const usbLab = h('label', { title: usbTitle }, t('USB-Gerät'));
    const usbListEl = h('datalist', { id: `usb-${Math.random().toString(36).slice(2)}` });
    const usbIn = h('input', { type: 'text', value: d.usbDevice ?? '', title: usbTitle, placeholder: t('erstes passendes Gerät'),
      oninput: (e: Event) => (d.usbDevice = (e.target as HTMLInputElement).value.trim() || undefined) }) as HTMLInputElement;
    usbIn.setAttribute('list', usbListEl.id);
    const usbNote = h('div', { class: 'note wide' });
    const findUsb = async () => {
      const spec = getPluginDriver(d.driver)?.manifest.driver?.transport.usb;
      usbListEl.replaceChildren();
      if (!spec) return;
      try {
        const found = await machine.usbDevices(spec.ids);
        for (const u of found) usbListEl.append(h('option', { value: u.id }, usbLabel(u)));
        usbNote.textContent = found.length
          ? t('Gefunden: {devices}', { devices: found.map(usbLabel).join(', ') })
          : t('Kein passendes USB-Gerät angeschlossen ({ids}).', { ids: spec.ids.map((i) => `${i.vid}:${i.pid}`).join(', ') });
      } catch (e) {
        usbNote.textContent = t('USB-Geräte konnten nicht gelesen werden: {error}', { error: tBackend(String(e)) });
      }
    };
    const usbBtn = h('button', { class: 'btn small', title: t('Angeschlossene USB-Geräte suchen, die der Treiber unterstützt'), onclick: () => void findUsb() }, t('Suchen …'));
    rows.push(usbLab, h('span', { class: 'conn-row' }, usbIn, usbBtn), usbListEl, usbNote);
    syncUsb = () => {
      const kinds = d.fw === 'plugin' ? getPluginDriver(d.driver)?.manifest.driver?.transport.kinds ?? [] : [];
      const offers = kinds.includes('usb');
      connUsbOpt.hidden = !offers;
      usbLab.hidden = usbIn.parentElement!.hidden = usbNote.hidden = !offers;
      if (!offers && d.conn === 'usb') ((d.conn = 'serial'), (connSel.value = 'serial'));
      if (offers && !kinds.includes('serial') && d.conn === 'serial') ((d.conn = 'usb'), (connSel.value = 'usb'));
      if (offers && isTauri()) void findUsb();
    };
    syncUsb();
  }
  // Schnittstelle frei eintragbar (z. B. COM3, /dev/ttyUSB0), erkannte Schnittstellen als Vorschlag
  const portList = h('datalist', { id: `ports-${Math.random().toString(36).slice(2)}` });
  const portIn = h('input', { type: 'text', value: d.port, placeholder: t('z. B. COM3 oder /dev/ttyUSB0'), oninput: (e: Event) => (d.port = (e.target as HTMLInputElement).value.trim()) });
  portIn.setAttribute('list', portList.id);
  rows.push(h('label', { title: t('Feste USB-Schnittstelle dieses Geräts') }, t('USB-Schnittstelle')), portIn, portList);
  machine.ports().then((ps) => ps.forEach((p) => portList.append(h('option', { value: p.name }, p.description || p.name)))).catch(() => {});
  const baudLab = h('label', {}, t('Baudrate'));
  const baud = h('select', { onchange: (e: Event) => (d.baud = Number((e.target as HTMLSelectElement).value)) },
    ...[57600, 115200, 230400, 250000, 460800, 921600].map((b) => h('option', { value: String(b), selected: b === d.baud }, String(b))),
  );
  rows.push(baudLab, baud);
  nonRuidaEls.push(baudLab, baud);
  const dtrLab = h('label', { title: t('DTR-Signal beim Öffnen der USB-Schnittstelle. Auto = unverändert (heutiges Verhalten).') }, t('DTR-Signal'));
  const dtrSel = h('select', { onchange: (e: Event) => {
    const v = (e.target as HTMLSelectElement).value;
    d.dtr = v === 'auto' ? undefined : v === 'on';
  } },
    h('option', { value: 'auto', selected: d.dtr === undefined }, t('Automatisch')),
    h('option', { value: 'on', selected: d.dtr === true }, t('An')),
    h('option', { value: 'off', selected: d.dtr === false }, t('Aus')),
  ) as HTMLSelectElement;
  rows.push(dtrLab, dtrSel);
  nonRuidaEls.push(dtrLab, dtrSel);
  const hostIn = h('input', { type: 'text', value: d.host, oninput: (e: Event) => (d.host = (e.target as HTMLInputElement).value.trim()) }) as HTMLInputElement;
  const portEls: { tcp?: HTMLInputElement; http?: HTMLInputElement; ruida?: HTMLInputElement } = {};
  const discoverNote = h('div', { class: 'note wide' });
  discoverNote.hidden = true;
  const fluidDiscoverBtn = h('button', {
    class: 'btn small', title: t('Laser-Steuerungen im lokalen Netzwerk suchen und Adresse, Ports und Steuerung übernehmen'),
    onclick: () => openNetDiscovery({
      pickLabel: () => t('Übernehmen'),
      onPick: (c) => {
        const p = candidatePatch(c);
        if (p.fw !== d.fw) ((fwSel.value = p.fw), fwSel.dispatchEvent(new Event('change')));
        if (p.driver) pickDriver(p.driver, p.tcpPort);
        d.host = hostIn.value = p.host!;
        d.conn = connSel.value = 'tcp';
        if (p.tcpPort && portEls.tcp) d.tcpPort = Number((portEls.tcp.value = String(p.tcpPort)));
        if (p.httpPort && portEls.http) d.httpPort = Number((portEls.http.value = String(p.httpPort)));
        if (p.ruidaPort && portEls.ruida) d.ruidaPort = Number((portEls.ruida.value = String(p.ruidaPort)));
        if (p.bedW && p.bedH) ((bed.w = p.bedW), (bed.h = p.bedH), (bw.value = String(p.bedW)), (bh.value = String(p.bedH)));
        discoverNote.hidden = false;
        discoverNote.textContent = t('Übernommen: {name} unter {host}. Bitte die Einstellungen prüfen und speichern.', { name: c.version, host: c.host });
      },
    }),
  }, t('Suchen …'));
  rows.push(h('label', {}, t('WLAN-Adresse')), h('span', { class: 'conn-row' }, hostIn, fluidDiscoverBtn), discoverNote);
  {
    const rPortTitle = t('UDP-Zielport der Ruida-Steuerung (Standard 50200)');
    const rPortLab = h('label', { title: rPortTitle }, t('UDP-Datenport'));
    const rPortEl = numInput('', (v) => v > 0 && v <= 65535 && (d.ruidaPort = Math.round(v)), rPortTitle);
    rPortEl.value = String(d.ruidaPort || 50200);
    portEls.ruida = rPortEl;
    const jPortTitle = t('UDP-Port für Ruida-Tastenbefehle (Standard 50207, 0 = aus)');
    const jPortLab = h('label', { title: jPortTitle }, t('UDP-Tastenport'));
    const jPortEl = numInput('', (v) => v >= 0 && v <= 65535 && (d.ruidaJogPort = Math.round(v)), jPortTitle);
    jPortEl.value = String(d.ruidaJogPort ?? 50207);
    rows.push(rPortLab, rPortEl, jPortLab, jPortEl);
    ruidaEls.push(rPortLab, rPortEl, jPortLab, jPortEl);
  }
  {
    const tcpEl = num(t('Telnet-Port'), () => d.tcpPort, (v) => (d.tcpPort = Math.round(v)));
    const tcpLab = rows[rows.length - 2] as HTMLElement;
    const wsEl = num(t('WebSocket-Port'), () => d.wsPort, (v) => (d.wsPort = Math.round(v)), t('FluidNC: 81; ist er nicht erreichbar, wird 80 versucht'));
    const wsLab = rows[rows.length - 2] as HTMLElement;
    const httpEl = num(t('Web-Port'), () => d.httpPort, (v) => (d.httpPort = Math.round(v)), t('Weboberfläche von FluidNC (meist 80): zum Hochladen auf SD-Karte/Flash und für die Suche'));
    const httpLab = rows[rows.length - 2] as HTMLElement;
    portEls.tcp = tcpEl;
    portEls.http = httpEl;
    nonRuidaEls.push(tcpLab, tcpEl, wsLab, wsEl, httpLab, httpEl);
  }
  // Remote KizamuBeam: host address is the network address above
  const remotePortIn = num(t('Host-Port'), () => d.remotePort, (v) => (d.remotePort = Math.round(v)), t('Port eines anderen KizamuBeam im Host-Modus (Standard 47900)'));
  const pairState = h('span', { class: 'note' });
  const showPair = async () => {
    const name = await pairedHost(d.remoteFp);
    pairState.textContent = name ? t('Gekoppelt mit {host}', { host: name }) : t('Nicht gekoppelt');
    forgetBtn.hidden = !name;
  };
  const forgetBtn = h('button', {
    class: 'btn small', title: t('Den Schlüssel für diesen Host auf diesem Rechner löschen'),
    onclick: async () => {
      if (!await confirmAsync(t('Kopplung mit diesem Host auf diesem Rechner aufheben?'))) return;
      await forgetHost(d.remoteFp).catch(() => {});
      d.remoteFp = '';
      void showPair();
    },
  }, t('Aufheben')) as HTMLButtonElement;
  const pair = async () => {
    const r = await openPairDialog(d.host, d.remotePort);
    if (!r) return;
    d.remoteFp = r.fingerprint;
    d.conn = 'remote';
    connSel.value = 'remote';
    void showPair();
  };
  rows.push(h('label', { title: t('Laser an einem anderen Rechner mit KizamuBeam steuern. Dort unter Laser → Fernsteuerung den Host-Modus einschalten.') }, t('Kopplung')),
    h('span', { class: 'conn-row' }, pairState,
      h('button', {
        class: 'btn small', title: t('Rechner im Host-Modus im lokalen Netzwerk suchen'),
        onclick: async () => {
          const f = await openHostDiscovery(d.remotePort || 47900);
          if (!f) return;
          d.host = hostIn.value = f.host;
          d.remotePort = f.port;
          remotePortIn.value = String(f.port);
          d.conn = 'remote';
          connSel.value = 'remote';
          // Already paired on this computer: use the stored key, otherwise pair right away
          if (f.paired) {
            d.remoteFp = f.fingerprint;
            void showPair();
          } else await pair();
        },
      }, t('Host suchen …')),
      h('button', { class: 'btn small', onclick: pair }, t('Koppeln …')),
      forgetBtn));
  void showPair();
  // Empfangspuffer für die Zeichenzählung; größer = flüssiger bei vielen kurzen Zeilen (Bildgravur)
  const bufNote = h('div', { class: 'note wide' });
  const bufSel = h('select', { onchange: (e: Event) => (d.rxBuffer = Number((e.target as HTMLSelectElement).value)) },
    ...[127, 256, 512, 1024].map((b) => h('option', { value: String(b), selected: b === d.rxBuffer }, b === 127 ? t('127 Bytes (sicher)') : t('{n} Bytes', { n: b }))),
  ) as HTMLSelectElement;
  if (![127, 256, 512, 1024].includes(d.rxBuffer)) bufSel.append(h('option', { value: String(d.rxBuffer), selected: true }, t('{n} Bytes', { n: d.rxBuffer })));
  const measureBuf = () => {
    const bf = machine.status.bf;
    if (!isCurrent || !machine.connected) return void (bufNote.textContent = t('Zum Messen erst verbinden.'));
    if (machine.running || machine.status.state !== 'Idle') return void (bufNote.textContent = t('Zum Messen muss die Maschine still stehen.'));
    if (!bf) return void (bufNote.textContent = t('Die Steuerung meldet ihren Puffer nicht (Bf: im Statusbericht; bei GRBL mit $10=2). Größere Werte nur ausprobieren: treten Fehler oder Aussetzer auf, zurück auf 127.'));
    const free = Math.max(64, bf[1] - 1);
    if (![...bufSel.options].some((o) => o.value === String(free))) bufSel.append(h('option', { value: String(free) }, t('{n} Bytes', { n: free })));
    bufSel.value = String(free);
    d.rxBuffer = free;
    bufNote.textContent = t('Die Steuerung meldet {n} Bytes freien Empfangspuffer; eingestellt auf {m}.', { n: bf[1], m: free });
  };
  {
    const bufLab = h('label', { title: t('Wie viele Zeichen KizamuBeam an die Steuerung schickt, bevor sie bestätigt hat. Wirkt beim nächsten Verbinden.') }, t('Empfangspuffer'));
    const bufRow = h('span', { class: 'conn-row' }, bufSel, h('button', { class: 'btn small', title: t('Pufferstand der verbundenen Steuerung lesen'), onclick: measureBuf }, t('Messen')));
    rows.push(bufLab, bufRow, bufNote);
    nonRuidaEls.push(bufLab, bufRow, bufNote);
  }
  bool(t('Beim Verbinden referenzieren'), () => d.homeOnConnect, (v) => (d.homeOnConnect = v), t('Nach dem Verbinden eine Referenzfahrt starten'));
  rows.push(h('label', { title: t('Ohne Endschalter bietet der Assistent „Laser einrichten“ keine Referenzfahrt an') }, t('Endschalter')), h('select', { onchange: (e: Event) => (d.limitSwitches = (e.target as HTMLSelectElement).value as Device['limitSwitches']) },
    h('option', { value: 'unknown', selected: d.limitSwitches === 'unknown' }, t('Unbekannt')),
    h('option', { value: 'yes', selected: d.limitSwitches === 'yes' }, t('Vorhanden')),
    h('option', { value: 'no', selected: d.limitSwitches === 'no' }, t('Keine')),
  ));
  newTab(t('Rahmen & Zeiger'));
  head(t('Rahmen'));
  num(t('Geschwindigkeit (mm/min)'), () => d.frameSpeed, (v) => (d.frameSpeed = v));
  bool(t('Mit Laser (schwach)'), () => d.frameLaser, (v) => (d.frameLaser = v), t('Rahmen mit niedriger Leistung sichtbar machen'));
  num(t('Leistung (%)'), () => d.framePower, (v) => (d.framePower = Math.min(100, v)));
  num(t('Wiederholen höchstens (min)'), () => d.frameRepeatMinutes, (v) => (d.frameRepeatMinutes = v), t('„Rahmen wiederholen“ endet nach dieser Zeit von selbst'));
  bool(t('Nach dem Rahmen zum Start zurückfahren'), () => d.frameReturn !== false, (v) => (d.frameReturn = v), t('Aus: der Kopf bleibt nach dem Rahmen an der ersten Ecke stehen'));
  head(t('Testfeuer im Bewegen-Fenster'));
  const fireRows = fireSettings(d);
  const fireTabIndex = tabs.length - 1;
  rows.push(...fireRows.rows);
  // Rotpunkt-Zeiger (Issue #213): Versatz je Gerät, mit visueller Darstellung statt Vorzeichenrätsel
  head(t('Rotpunkt-Zeiger (Pointer-Offset)'));
  if (!d.pointerOffset) d.pointerOffset = { x: 0, y: 0, enabled: false }; // Altgeräte aus localStorage/Presets ohne Feld
  const poDiagram = h('div', { class: 'wide pointer-diagram' });
  const poSentence = h('div', { class: 'note wide' });
  const poRotNote = h('div', { class: 'note wide' });
  const poFmt = (v: number) => `${v < 0 ? '' : '+'}${v.toFixed(1)}`;
  const updatePointer = () => {
    const o = d.pointerOffset;
    const s = 4, cx = 110, cy = 60; // px pro mm; Zeigerpunkt in der Mitte
    // Technisch: Diagrammtexte im Geräteeinstellungs-Dialog (Baseline: 9/10/10)
    const fTe = groupFactor(resolveTypography(getTypography()), 'technical');
    const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
    const bx = clamp(cx + o.x * s, 14, 206), by = clamp(cy - o.y * s, 14, 106); // +Y = hinten/oben
    setTrustedSvg(
      poDiagram,
      `<svg viewBox="0 0 220 120" width="220" height="120" role="img">` +
      `<rect x="4" y="4" width="212" height="112" fill="none" stroke="currentColor" stroke-opacity="0.3" rx="4"/>` +
      `<text x="10" y="18" font-size="${9 * fTe}" fill="currentColor" fill-opacity="0.6">+Y ↑ · +X →</text>` +
      `<line x1="${cx}" y1="${cy}" x2="${bx}" y2="${by}" stroke="currentColor" stroke-dasharray="4 3"/>` +
      `<circle cx="${cx}" cy="${cy}" r="5" fill="#4da3ff"/>` +
      `<text x="${cx + 9}" y="${cy + 4}" font-size="${10 * fTe}" fill="#4da3ff">${escapeXml(t('Zeiger'))}</text>` +
      `<g stroke="#ff5252" stroke-width="2"><line x1="${bx - 6}" y1="${by}" x2="${bx + 6}" y2="${by}"/><line x1="${bx}" y1="${by - 6}" x2="${bx}" y2="${by + 6}"/></g>` +
      `<text x="${bx + 9}" y="${by + 4}" font-size="${10 * fTe}" fill="#ff5252">${escapeXml(t('Strahl'))}</text></svg>`,
    );
    poSentence.textContent =
      (o.enabled ? '' : t('Derzeit ausgeschaltet. ')) +
      t('Der Strahl trifft {x} mm in X und {y} mm in Y vom Zeigerpunkt entfernt.', { x: poFmt(o.x), y: poFmt(o.y) });
    poRotNote.textContent = rotaryOn(d) ? t('Mit Drehachse wirkt nur X; Y ist abgeschaltet.') : '';
    poRotNote.hidden = !rotaryOn(d);
  };
  const poEnabled = h('input', {
    type: 'checkbox', checked: d.pointerOffset.enabled,
    onchange: (e: Event) => ((d.pointerOffset.enabled = (e.target as HTMLInputElement).checked), updatePointer()),
  });
  rows.push(h('label', { title: t('Versatz aktivieren: Positionieren und Startreferenz (Aktuell/Benutzer) verschieben sich um den Offset') }, t('Zeigerversatz einschalten')), h('span', {}, poEnabled));
  const poNum = (label: string, title: string, get: () => number, set: (v: number) => void) => {
    const max = Math.max(bed.w, bed.h, 1);
    const el = numInput('', (v) => {
      if (!Number.isFinite(v)) return;
      set(Math.max(-max, Math.min(max, v)));
      el.value = dec(get().toFixed(2));
      updatePointer();
    }, title);
    el.value = dec(get().toFixed(2));
    rows.push(h('label', { title }, label), el);
  };
  poNum(t('Versatz X (mm)'), t('Lage des Strahls gegenüber dem Zeigerpunkt in X, aus der Kalibrierung (Position Strahl minus Position Zeiger)'), () => d.pointerOffset.x, (v) => (d.pointerOffset.x = v));
  poNum(t('Versatz Y (mm)'), t('Lage des Strahls gegenüber dem Zeigerpunkt in Y (mit Drehachse ohne Wirkung)'), () => d.pointerOffset.y, (v) => (d.pointerOffset.y = v));
  rows.push(poDiagram, poSentence, poRotNote);
  rows.push(h('div', { class: 'note wide' }, t('Nur für Positionieren, Startreferenz (Aktuelle Position/Benutzer-Ursprung) und Rotpunkt-Framing. Geometrie, Schnitt und G-Code-Export bleiben Werkzeuglaser.')));
  updatePointer();
  // Typografie live nachführen, beim Schließen abmelden
  const offTypo = onTypographyChange(() => updatePointer());
  newTab(t('Energie'));
  const energyTabIndex = tabs.length - 1;
  const energyRows = energySettingsRows(d.energy);
  rows.push(...energyRows);
  newTab(t('G-Code'));
  {
    const fncHead = head('FluidNC');
    const fncLab = h('label', { title: t('Bei WLAN-Aussetzern läuft ein Job von SD-Karte oder Flash weiter; er wird vor dem Start über die Weboberfläche hochgeladen') }, t('Job ausführen'));
    const fncSel = h('select', { onchange: (e: Event) => (d.runFrom = (e.target as HTMLSelectElement).value as Device['runFrom']) },
      h('option', { value: 'stream', selected: d.runFrom === 'stream' }, t('Vom Rechner senden')),
      h('option', { value: 'sd', selected: d.runFrom === 'sd' }, t('Auf SD-Karte laden und dort starten')),
      h('option', { value: 'localfs', selected: d.runFrom === 'localfs' }, t('Im Flash speichern und dort starten')),
    );
    const fncEmpty = h('label', {}, '');
    const fncBtns = h('span', { class: 'conn-row' },
      h('button', { class: 'btn small', title: t('config.yaml der verbundenen Steuerung lesen und ändern'), onclick: () => import('../fluidncDialog').then((m) => m.openFluidConfig()) }, t('Konfiguration …')),
      h('button', { class: 'btn small', title: t('Dateien auf SD-Karte und Flash'), onclick: () => import('../fluidncDialog').then((m) => m.openFluidFiles(ed)) }, t('Dateien …')),
    );
    const scrHead = head(t('G-Code-Skripte'));
    rows.push(fncLab, fncSel, fncEmpty, fncBtns);
    // Move scrHead after fncBtns in rows
    rows.splice(rows.indexOf(scrHead), 1);
    rows.push(scrHead);
    nonRuidaEls.push(fncHead, fncLab, fncSel, fncEmpty, fncBtns, scrHead);
  }
  const script = (label: string, title: string, get: () => string, set: (v: string) => void) => {
    const el = h('textarea', { class: 'script', rows: 3, spellcheck: false, placeholder: t('Eine Zeile je Befehl'), oninput: (e: Event) => set((e.target as HTMLTextAreaElement).value) }) as HTMLTextAreaElement;
    el.value = get();
    const lab = h('label', { class: 'wide', title }, label);
    rows.push(lab, el);
    nonRuidaEls.push(lab, el);
  };
  script(t('Vor dem Job'), t('Wird nach G21, G90 und dem Laser-Modus gesendet, vor der ersten Bewegung'), () => d.startScript, (v) => (d.startScript = v));
  script(t('Nach dem Job'), t('Wird nach dem Ausschalten des Lasers (M5) gesendet, vor dem Programmende'), () => d.endScript, (v) => (d.endScript = v));
  {
    const gcodeNote = h('div', { class: 'note wide' }, t('Gilt für Jobs und gespeicherten G-Code, nicht für Rahmenfahrten. Die Zeilen werden unverändert gesendet.'));
    const ruidaGcodeNote = h('div', { class: 'note wide' }, t('Ruida-Steuerungen verwenden binäre .rd-Aufträge statt G-Code. Start- und Endskripte entfallen.'));
    rows.push(gcodeNote, ruidaGcodeNote);
    nonRuidaEls.push(gcodeNote);
    ruidaEls.push(ruidaGcodeNote);
  }
  const syncFw = () => {
    const isRuida = d.fw === 'ruida';
    const isPlugin = d.fw === 'plugin';
    for (const el of ruidaEls) el.hidden = !isRuida;
    // G-code settings (power scale, air, ports, buffer, scripts) don't apply to Ruida or driver plugins
    for (const el of nonRuidaEls) el.hidden = isRuida || isPlugin;
    syncDriver();
    connTcpOpt.textContent = isRuida ? t('Netzwerk (UDP)') : isPlugin ? t('Netzwerk') : t('WLAN (Telnet)');
    connWsOpt.hidden = isRuida || isPlugin;
    if ((isRuida || isPlugin) && d.conn === 'ws') {
      d.conn = 'tcp';
      connSel.value = 'tcp';
    }
  };
  syncFw();
  newTab(t('Makros'));
  const macroTabIndex = tabs.length - 1;
  const macroRows = macroSettings(d, initialSection === 'macros' ? focusMacro : undefined);
  rows.push(...macroRows.rows);
  newTab(t('Erweitert'));
  head(t('KI-Agenten'));
  const limit = (label: string, title: string, get: () => number, set: (v: number) => void) => {
    const el = numInput('', (v) => {
      set(v);
      el.value = String(get());
    }, title);
    el.value = String(get());
    rows.push(h('label', { title }, label), el);
  };
  limit(t('Höchste Leistung (%)'), t('Jobs, die ein KI-Agent anfordert, dürfen auf keinem Layer mehr Leistung haben'),
    () => d.agentMaxPower, (v) => (d.agentMaxPower = Math.max(0, Math.min(100, v))));
  limit(t('Kleinste Geschwindigkeit (mm/min)'), t('Jobs, die ein KI-Agent anfordert, dürfen nirgends langsamer sein (0 = keine Grenze)'),
    () => d.agentMinSpeed, (v) => (d.agentMinSpeed = Math.max(0, v)));
  rows.push(h('div', { class: 'note wide' }, t('Gerätevorlagen für neue Geräte stehen im Dialog „Geräte …“.')));
  const readNote = h('div', { class: 'note wide' });
  // Lesen nur vom verbundenen Gerät und nur bei FluidNC, GRBL-artigen Steuerungen und Ruida
  const canRead = () => isCurrent && machine.connected && !machine.running && FIRMWARES[d.fw].read !== null;
  const readBtn: HTMLButtonElement = h('button', {
    class: 'btn',
    disabled: !canRead(),
    title: t('Arbeitsbereich, Eilgang, Beschleunigung und Leistungsskala aus der Steuerung lesen (FluidNC, GRBL, grblHAL)'),
    onclick: () => {
      readNote.textContent = t('Lese Einstellungen …');
      const got: Record<string, number> = {};
      const off = machine.on((e) => {
        if (e.type !== 'line') return;
        // FluidNC: $/axes/x/max_travel_mm=400.000 · GRBL/Ruida: $130=400.000
        let m = /\/axes\/([xy])\/(max_travel_mm|max_rate_mm_per_min|acceleration_mm_per_sec2)\s*[=:]\s*([\d.]+)/i.exec(e.line);
        if (m) got[`${m[1].toLowerCase()}.${m[2]}`] = Number(m[3]);
        m = /^\$(30|11[01]|12[01]|13[01])=([\d.]+)/.exec(e.line);
        if (m) {
          const key: Record<string, string> = { '30': 'smax', '110': 'x.max_rate_mm_per_min', '111': 'y.max_rate_mm_per_min', '120': 'x.acceleration_mm_per_sec2', '121': 'y.acceleration_mm_per_sec2', '130': 'x.max_travel_mm', '131': 'y.max_travel_mm' };
          got[key[m[1]]] = Number(m[2]);
        }
      });
      if (FIRMWARES[d.fw].read === 'fluidnc') {
        for (const ax of ['x', 'y']) for (const k of ['max_travel_mm', 'max_rate_mm_per_min', 'acceleration_mm_per_sec2']) machine.send(`$/axes/${ax}/${k}`);
      } else machine.send('$$');
      setTimeout(() => {
        off();
        const found: string[] = [];
        if (got['x.max_travel_mm'] && got['y.max_travel_mm']) {
          bed.w = got['x.max_travel_mm'];
          bed.h = got['y.max_travel_mm'];
          bw.value = String(bed.w);
          bh.value = String(bed.h);
          found.push(t('Arbeitsbereich {w} × {h} mm', { w: bed.w, h: bed.h }));
        }
        const r = Math.min(got['x.max_rate_mm_per_min'] || Infinity, got['y.max_rate_mm_per_min'] || Infinity);
        if (isFinite(r)) ((d.rapid = r), (rapid.value = String(r)), found.push(t('Eilgang {r} mm/min', { r })));
        const a = Math.min(got['x.acceleration_mm_per_sec2'] || Infinity, got['y.acceleration_mm_per_sec2'] || Infinity);
        if (isFinite(a)) ((d.accel = a), (accel.value = String(a)), found.push(t('Beschleunigung {a} mm/s²', { a })));
        if (got.smax && sMaxRef.el && d.fw !== 'ruida') ((d.sMax = got.smax), (sMaxRef.el.value = String(got.smax)), found.push(t('S-Wert für 100 % {smax}', { smax: got.smax })));
        readNote.textContent = found.length ? t('Gelesen: {found}. Mit „Übernehmen“ speichern.', { found: found.join(', ') }) : t('Keine Werte erhalten. Details stehen in der Konsole.');
      }, 2500);
    },
  }, t('Von der Maschine lesen'));
  // „Von der Maschine lesen“ gehört zu Allgemein (erster Tab), nicht ans Ende.
  tabs[0].rows.push(
    h('label', {}, ''),
    h('span', { class: 'conn-row' }, readBtn),
    readNote,
  );
  let activeTab = initialSection === 'fire' ? fireTabIndex : initialSection === 'macros' ? macroTabIndex : lastDeviceTab < tabs.length ? lastDeviceTab : 0;
  const selectTab = (i: number) => {
    activeTab = lastDeviceTab = i;
    tabBtns.forEach((b, k) => b.classList.toggle('cur', k === i));
    panels.forEach((p, k) => (p.hidden = k !== i));
  };
  const tabBtns = tabs.map((tb, i) =>
    h('button', { class: 'btn small' + (i === activeTab ? ' cur' : ''), onclick: () => selectTab(i) }, tb.label),
  );
  const panels = tabs.map((tb, i) => h('div', { class: 'form', hidden: i !== activeTab }, ...tb.rows));
  const dlg = h('dialog', { class: 'device-dialog' },
    h('h3', {}, t('Geräteeinstellungen: {name}', { name: target.name })),
    h('div', { class: 'dtab-bar' }, ...tabBtns),
    ...panels,
    h('div', { class: 'dialog-buttons' },
      h('button', { class: 'btn', onclick: () => dlg.close() }, t('Abbrechen')),
      h('button', {
        class: 'btn primary',
        onclick: () => {
          // Felder, die noch den Fokus haben, zuerst übernehmen
          if (deviceEditBlocked()) return;
          (document.activeElement as HTMLElement | null)?.blur();
          if (!fireRows.save(() => selectTab(fireTabIndex))) return;
          if (!macroRows.save(() => selectTab(macroTabIndex))) return;
          saveEnergySettings(energyRows, () => selectTab(energyTabIndex), () => {
            if (deviceEditBlocked()) return;
            Object.assign(target, d, { bedW: bed.w, bedH: bed.h });
            if (isCurrent) applyBed(ed);
            deviceChanged();
            dlg.close();
            onDone?.();
          });
        },
      }, t('Übernehmen')),
    ),
  );
  dlg.addEventListener('close', () => (offTypo(), dlg.remove()));
  dlg.addEventListener('keydown', (e) => e.stopPropagation());
  document.body.append(dlg);
  dlg.showModal();
  // Stabile Dialoggröße: größter Tab als Referenz, kein Springen beim Wechsel.
  // Nur offsetHeight (durch max-height begrenzt): min-height darf die innere
  // Scrollbegrenzung nicht aushebeln, sonst scrollt der ganze Dialog und
  // Abbrechen/Übernehmen rutschen bei niedrigen Fenstern aus dem Sichtfeld.
  {
    const prevVis = dlg.style.visibility;
    dlg.style.visibility = 'hidden';
    let max = 0;
    panels.forEach((_p, i) => {
      panels.forEach((q, k) => (q.hidden = k !== i));
      const p = panels[i] as HTMLElement;
      max = Math.max(max, p.offsetHeight);
    });
    panels.forEach((q, k) => (q.hidden = k !== activeTab));
    if (max > 0) panels.forEach((p) => ((p as HTMLElement).style.minHeight = `${max}px`));
    dlg.style.visibility = prevVis;
  }
  if (initialSection === 'fire') fireRows.focusEnabled();
}
