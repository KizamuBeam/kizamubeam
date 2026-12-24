// Dialog "Find lasers on the network": scans the own network or an IP range (src/netDiscovery.ts,
// src-tauri/src/discover.rs) and hands the chosen controller to the caller.
import { Device, fwLabel } from '../gcode';
import { h, showDialog } from '../dom';
import { t, tBackend, tn } from '../i18n';
import { isTauri } from '../machine';
import { candidateName, knownDevice, mergeHits, NetCandidate, NetHit, NetInfo, NetOutcome } from '../netDiscovery';
import { store } from './state';
import { version as APP_VERSION } from '../../package.json';
import type { CatalogEntry } from '../catalog';
import type { DriverDiscover } from '../plugins/manifest';

/** A driver probe for the scan, with where the driver comes from */
interface ProbeSource {
  id: string;
  name: string;
  discover: DriverDiscover;
  /** Catalogue entry when the driver is not installed yet */
  entry?: CatalogEntry;
}

/** Installed driver plugins with a discovery probe, then those from the catalogue that aren't installed */
async function driverProbes(withCatalog: boolean): Promise<{ probes: ProbeSource[]; catalogError?: string }> {
  const [{ pluginDrivers }, { localText, allPacks }] = await Promise.all([import('../plugins/registry'), import('../packs')]);
  const probes: ProbeSource[] = pluginDrivers()
    .filter((d) => d.manifest.driver?.discover)
    .map((d) => ({ id: d.id, name: d.name, discover: d.manifest.driver!.discover! }));
  if (!withCatalog) return { probes };
  try {
    const { fetchCatalog, catalogState } = await import('../catalog');
    const cat = await fetchCatalog();
    for (const e of cat.packs) {
      if (!e.drivers || catalogState(e, allPacks().find((x) => x.pack.id === e.id)?.pack, APP_VERSION) !== 'install') continue;
      for (const d of e.drivers) {
        if (probes.some((p) => p.id === d.id)) continue;
        probes.push({ id: d.id, name: localText(d.name) || d.id, discover: d.discover, entry: e });
      }
    }
    return { probes: probes.slice(0, 32) };
  } catch (e) {
    return { probes, catalogError: tBackend(String((e as Error).message ?? e)) };
  }
}

/** Installs the pack of a catalogue driver after the usual confirmation; true when it is installed */
async function installDriver(entry: CatalogEntry): Promise<boolean> {
  const [{ fetchCatalogPack }, { installPackFile }] = await Promise.all([import('../catalog'), import('../packsDialog')]);
  try {
    const text = await fetchCatalogPack(entry);
    return !!(await installPackFile(entry.file, text, true));
  } catch (e) {
    alert(String((e as Error).message ?? e));
    return false;
  }
}

export interface NetPickOptions {
  /** Button text per row; `known` is the device that already uses this address */
  pickLabel: (c: NetCandidate, known: Device | undefined) => string;
  onPick: (c: NetCandidate, known: Device | undefined) => void;
}

/** Search the network for laser controllers; onPick gets the candidate the user picked */
export function openNetDiscovery(opts: NetPickOptions) {
  let info: NetInfo | null = null;
  let running = false;
  let hits: NetHit[] = [];

  const netNote = h('div', { class: 'note' });
  const ownRadio = h('input', { type: 'radio', name: 'net-scope', checked: true, onchange: () => syncScope() }) as HTMLInputElement;
  const rangeRadio = h('input', { type: 'radio', name: 'net-scope', onchange: () => syncScope() }) as HTMLInputElement;
  const startIn = h('input', { type: 'text', placeholder: '192.168.1.1', class: 'net-ip' }) as HTMLInputElement;
  const endIn = h('input', { type: 'text', placeholder: '192.168.1.254', class: 'net-ip' }) as HTMLInputElement;
  const syncScope = () => (startIn.disabled = endIn.disabled = ownRadio.checked || running);

  const telnetOn = h('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
  const telnetPorts = h('input', { type: 'text', value: '23', class: 'net-ports', title: t('Ports, durch Komma getrennt, Bereiche mit Bindestrich, z. B. 23, 8080-8082') }) as HTMLInputElement;
  const httpOn = h('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
  const httpPort = h('input', { type: 'text', value: '80', class: 'net-ports' }) as HTMLInputElement;
  const ruidaOn = h('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
  const driversOn = h('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
  let sources: ProbeSource[] = [];

  const bar = h('progress', { max: 1, value: 0, class: 'net-progress' }) as HTMLProgressElement;
  const status = h('div', { class: 'note' });
  const list = h('div', { class: 'fluid-files net-found' });
  const startBtn = h('button', { class: 'btn primary', onclick: () => (running ? cancel() : void start()) }, t('Suchen')) as HTMLButtonElement;

  const fill = () => {
    const found = mergeHits(hits, Object.fromEntries(sources.map((x) => [x.id, x.name])));
    list.replaceChildren();
    for (const c of found) {
      const known = knownDevice(c, store.devices);
      const entry = c.driver ? sources.find((x) => x.id === c.driver)?.entry : undefined;
      // Firmware name only where the version doesn't already say it (Ruida card names)
      const label = fwLabel(c.fw);
      const sameName = c.version.toLowerCase().startsWith(label.split(/[\s(]/)[0].toLowerCase());
      const details = [sameName ? '' : label, c.host, c.bed ? `${c.bed.w} × ${c.bed.h} mm` : ''].filter(Boolean).join(' · ');
      list.append(h('div', { class: 'fluid-file' },
        h('span', { class: 'grow' },
          h('b', {}, candidateName(c)), h('br'),
          h('span', { class: 'note' }, c.version !== candidateName(c) ? `${c.version} · ${details}` : details),
          c.state ? h('span', { class: 'note error' }, ` · ${t('Zustand: {state}', { state: c.state })}`) : '',
          entry ? h('span', { class: 'note' }, ` · ${t('Treiber-Plugin aus dem Katalog, noch nicht installiert')}`) : '',
          known ? h('span', { class: 'note' }, ` · ${t('schon als „{name}“ eingerichtet', { name: known.name })}`) : '',
        ),
        h('button', {
          class: 'btn small primary',
          onclick: async () => {
            cancel();
            if (entry && !(await installDriver(entry))) return;
            dlg.close();
            opts.onPick(c, known);
          },
        }, entry ? t('Treiber installieren …') : opts.pickLabel(c, known)),
      ));
    }
    return found.length;
  };

  let unlisten: (() => void)[] = [];
  const cancel = () => {
    if (!running) return;
    void import('@tauri-apps/api/core').then(({ invoke }) => invoke('net_discover_cancel')).catch(() => {});
  };

  async function start() {
    const telnet = telnetOn.checked ? telnetPorts.value.trim() : '';
    const http = httpOn.checked ? Number(httpPort.value.trim()) : 0;
    if (!telnet && !http && !ruidaOn.checked && !driversOn.checked) return void (status.textContent = t('Bitte mindestens eine Steuerungsart wählen.'));
    if (httpOn.checked && !(Number.isInteger(http) && http > 0 && http < 65536)) return void (status.textContent = t('Ungültiger Web-Port.'));
    const { invoke } = await import('@tauri-apps/api/core');
    const { listen } = await import('@tauri-apps/api/event');
    hits = [];
    fill();
    running = true;
    startBtn.textContent = t('Abbrechen');
    syncScope();
    bar.value = 0;
    status.textContent = t('Suche im Netzwerk …');
    let catalogNote = '';
    if (driversOn.checked) {
      const r = await driverProbes(true);
      sources = r.probes;
      if (r.catalogError) catalogNote = t('Der Katalog war nicht erreichbar; gesucht wird nur mit installierten Treibern ({error}).', { error: r.catalogError });
    } else sources = [];
    unlisten = [
      await listen<{ done: number; total: number }>('net-discover-progress', (e) => ((bar.max = e.payload.total), (bar.value = e.payload.done))),
      await listen<NetHit>('net-discover-hit', (e) => (hits.push(e.payload), fill())),
    ];
    try {
      const own = ownRadio.checked;
      const r = await invoke<NetOutcome>('net_discover', {
        opts: {
          start: own ? '' : startIn.value, end: own ? '' : endIn.value, telnetPorts: telnet, httpPort: http, ruida: ruidaOn.checked,
          drivers: sources.map((x) => ({ id: x.id, discover: x.discover })),
        },
      });
      hits = r.hits;
      const n = fill();
      const msgs = [
        r.cancelled ? t('Suche abgebrochen.') : '',
        n
          ? tn('{n} Steuerung gefunden ({first} – {last}).', '{n} Steuerungen gefunden ({first} – {last}).', n, { n, first: r.first, last: r.last })
          : t('Keine Steuerung gefunden ({first} – {last}). Ist der Laser eingeschaltet und im selben Netzwerk?', { first: r.first, last: r.last }),
        catalogNote,
        r.busyDrivers?.length ? t('Der Antwortport dieser Treiber ist belegt, ihre Steuerungen werden womöglich nicht gefunden: {drivers}.', { drivers: r.busyDrivers.map((id) => sources.find((x) => x.id === id)?.name ?? id).join(', ') }) : '',
        r.ruidaReplyPortBusy ? t('UDP-Port 40200 ist belegt (andere Lasersoftware oder eine offene Ruida-Verbindung). Ruida-Steuerungen antworten an diesen Port und werden deshalb womöglich nicht gefunden.') : '',
      ];
      status.textContent = msgs.filter(Boolean).join(' ');
      bar.value = bar.max;
    } catch (e) {
      status.textContent = tBackend(String(e));
    } finally {
      running = false;
      unlisten.forEach((u) => u());
      unlisten = [];
      startBtn.textContent = t('Suchen');
      syncScope();
    }
  }

  const row = (...els: (HTMLElement | string)[]) => h('label', { class: 'conn-row' }, ...els);
  const dlg = h('dialog', { class: 'fluid-dialog net-discover-dialog' },
    h('h3', {}, t('Laser im Netzwerk suchen')),
    h('div', { class: 'note' }, t('Gefunden werden nur Steuerungen, die wirklich antworten: GRBL, grblHAL und FluidNC über Telnet, die Weboberfläche von FluidNC, Ruida-Steuerungen über UDP und Steuerungen, die ein Treiber-Plugin erkennt. Treiber-Plugins schicken dafür ihre eigene, kurze Erkennungsabfrage. Die Suche fragt nur nach Status und Version; sie bewegt nichts und schaltet keinen Laser ein. macOS fragt beim ersten Mal nach dem Zugriff auf das lokale Netzwerk.')),
    netNote,
    row(ownRadio, t('Eigenes Netz')),
    row(rangeRadio, t('IP-Bereich'), startIn, '–', endIn),
    row(telnetOn, t('GRBL, grblHAL, FluidNC (Telnet), Ports'), telnetPorts),
    row(httpOn, t('FluidNC-Weboberfläche, Port'), httpPort),
    row(ruidaOn, t('Ruida (UDP-Port 50200)')),
    row(driversOn, t('Treiber-Plugins (installiert und aus dem Katalog)')),
    h('div', { class: 'conn-row' }, startBtn, bar),
    status,
    list,
    h('div', { class: 'dialog-buttons' }, h('button', { class: 'btn', onclick: () => dlg.close() }, t('Schließen'))),
  ) as HTMLDialogElement;
  showDialog(dlg, () => {
    cancel();
    unlisten.forEach((u) => u());
  });
  syncScope();
  if (!isTauri()) {
    startBtn.disabled = true;
    status.textContent = t('Die Maschinenanbindung gibt es nur in der Desktop-App.');
    return;
  }
  void import('@tauri-apps/api/core')
    .then(({ invoke }) => invoke<NetInfo | null>('net_local_network'))
    .then((n) => {
      info = n;
      if (!info) {
        netNote.textContent = t('Das eigene IPv4-Netz wurde nicht erkannt. Bitte einen IP-Bereich eingeben.');
        rangeRadio.checked = true;
        ownRadio.disabled = true;
      } else {
        startIn.value = info.autoFirst;
        endIn.value = info.autoLast;
        netNote.textContent = info.narrowed
          ? t('Dieser Rechner: {ip}/{prefix}. Das Netz ist groß, deshalb wird zuerst nur {first} – {last} durchsucht; einen anderen Bereich kannst du eingeben.', { ip: info.ip, prefix: info.prefix, first: info.autoFirst, last: info.autoLast })
          : t('Dieser Rechner: {ip}/{prefix}, durchsucht wird {first} – {last}.', { ip: info.ip, prefix: info.prefix, first: info.autoFirst, last: info.autoLast });
      }
      syncScope();
    })
    .catch((e) => (netNote.textContent = tBackend(String(e))));
}
