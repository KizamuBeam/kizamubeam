// Fenster „Werkzeugkasten“: alle Generatoren und Spezialwerkzeuge als Kacheln, nach Gruppen geordnet, mit
// Suche und Filter. Ein Klick ruft dieselbe Aktion auf wie Menü oder Funktionsleiste. Welche Kacheln es gibt,
// steht in apps.ts; Symbol, Aufruf und Verfügbarkeit kommen von der Aktion (toolbars.ts). Dazu kommen
// Vorlagen aus installierten Erweiterungen. Oben stehen Favoriten (Rechtsklick auf eine Kachel) und die
// zuletzt benutzten Werkzeuge; neue Werkzeuge tragen „NEU“, bis sie einmal benutzt wurden.
// The window can switch between tiles and a compact list (one row per tool, small icon and name, issue #448).
// Gemerkt wird alles im localStorage („kizamubeam.apps“).
import type { Editor } from './editor';
import { h } from './dom';
import { t, tn } from './i18n';
import { dockWindow, isNewWindow, showWindow } from './dock';
import { getAction, isButtonAction } from './toolbars';
import {
  buildToolboxGroups,
  fold,
  isNewIn,
  isValidPluginCategory,
  pushRecent,
  resolvePluginCategory,
  searchApps,
  appList,
  type ToolboxGroupInfo,
} from './apps';
import { ICONS } from './icons';
import { ensurePacks, onPacksChanged, packTemplates } from './packs';
import { startFromTemplate } from './templateDialogs';
import { pluginGenerators, pluginTools } from './plugins/registry';
import { openPluginTool, toolNeeds } from './plugins/toolDialog';
import { openAnalyzer } from './plugins/analyzeDialog';
import { openGenerator } from './generators/run';
import { version as APP_VERSION } from '../package.json';
import { isVisible, onWorkspaceChange } from './workspaces';

const KEY = 'kizamubeam.apps';
const svgUrl = (svg: string) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);

/** Gruppe im Werkzeugkasten: feste Gruppen, Plugin-Standardkategorien, freie Plugin-Kategorien oder „pack“ */
type Group = string;
type Section = Group | 'fav' | 'recent';
/** Tiles (default) or compact list */
type View = 'tiles' | 'list';

interface Tile {
  /** Kennung der Aktion bzw. „pack:<Paket>/<Nummer>“ */
  key: string;
  group: Group;
  name: string;
  desc: string;
  icon?: string;
  /** Vorschaubild (SVG) einer Vorlage */
  img?: string;
  /** Own icon of a plugin (iconImage, a checked PNG data: URL); shown instead of `icon` */
  png?: string;
  isNew: boolean;
  /** Stammt aus einer Erweiterung (erscheint auch im Filter „Erweiterungen“) */
  fromPack?: boolean;
  /** Plugin-Generator oder Plugin-Werkzeug (bekommt dezentes Plugin-Abzeichen) */
  isPlugin?: boolean;
  /** Comes with the app (core plugin): filtered by the workspace like the built-in tools */
  core?: boolean;
  /** Suchtext für Plugins und Vorlagen (gefaltet); Kern-Werkzeuge sucht apps.ts */
  text: string;
  /** false: ging gerade nicht (z. B. Auswahl fehlt), zählt nicht als benutzt */
  run: () => boolean | void;
}

interface State {
  /** Gewählter Filter; leer = alle Gruppen, 'pack' = alle Erweiterungs-Einträge */
  filter: Group | '';
  collapsed: Section[];
  favs: string[];
  recent: string[];
  /** Schon benutzte Werkzeuge (NEU verschwindet) */
  used: string[];
  view: View;
}

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const validGroupId = (id: unknown): id is Group => id === 'pack' || isValidPluginCategory(id);

function load(): State {
  const st: State = { filter: '', collapsed: [], favs: [], recent: [], used: [], view: 'tiles' };
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (raw && typeof raw === 'object') {
      if (validGroupId(raw.filter)) st.filter = raw.filter;
      st.collapsed = strings(raw.collapsed).filter((x) => x === 'fav' || x === 'recent' || validGroupId(x));
      st.favs = strings(raw.favs);
      st.recent = strings(raw.recent).slice(0, 6);
      st.used = strings(raw.used);
      if (raw.view === 'list') st.view = 'list';
    }
  } catch {
    /* Speicher nicht verfügbar */
  }
  return st;
}

function save(st: State) {
  try {
    localStorage.setItem(KEY, JSON.stringify(st));
  } catch {
    /* Speicher nicht verfügbar */
  }
}

function hint(ed: Editor, msg: string) {
  ed.hint = msg;
  ed.emit('tool');
}

/** All tiles of the toolbox, with plugins and templates (command search); empty before the window is built */
let toolboxTiles: () => readonly Tile[] = () => [];
export const toolboxEntries = (): readonly Pick<Tile, 'key' | 'name' | 'desc' | 'group' | 'fromPack' | 'core' | 'run'>[] => toolboxTiles();

/** Suchfeld des Fensters (für openAppsPanel) */
let searchBox: HTMLInputElement | null = null;

/** Werkzeugkasten einblenden und die Suche fokussieren (Menü Werkzeuge → Werkzeugkasten …) */
export function openAppsPanel() {
  showWindow('apps');
  requestAnimationFrame(() => {
    searchBox?.focus();
    searchBox?.select();
  });
}

export function buildAppsPanel(ed: Editor) {
  const body = dockWindow('apps', t('Werkzeugkasten'), { left: true });
  const st = load();
  let groups: ToolboxGroupInfo[] = buildToolboxGroups([], ICONS);

  // Werkzeuge aus apps.ts; ihre Aktion entscheidet, ob sie gerade gehen
  const tools: Tile[] = appList()
    .filter((a) => getAction(a.id))
    .map((a): Tile => {
      const act = getAction(a.id)!;
      return {
        key: a.id, group: a.group, name: a.name, desc: a.desc, icon: isButtonAction(act) ? act.icon : undefined, isNew: isNewIn(a.since, APP_VERSION), text: '',
        run: () => {
          if (act.enabled && !act.enabled()) {
            hint(ed, a.group === 'image' ? t('„{name}“: erst ein Bild auswählen.', { name: a.name }) : t('„{name}“: erst passende Objekte auswählen.', { name: a.name }));
            return false;
          }
          act.run();
        },
      };
    });
  const manage = getAction('packs');
  const buildPackState = () => {
    const gens = pluginGenerators();
    // Fill patterns (#639) are chosen in the layer dialog, not in the toolbox
    const ptools = pluginTools().filter((x) => x.type !== 'fill');
    groups = buildToolboxGroups([...gens, ...ptools], ICONS);
    const groupById = new Map(groups.map((g) => [g.id, g]));
    const packTiles: Tile[] = [
      // Generators from extension plugins
      ...gens.map((g): Tile => {
        const cat = resolvePluginCategory(g, ICONS);
        const group = cat?.id ?? 'pack';
        const gInfo = groupById.get(group);
        return {
          key: g.id, group, name: g.name, desc: g.desc ? `${g.desc} (${g.pack.name})` : g.pack.name, icon: g.icon, png: g.manifest.iconImage,
          isNew: false, fromPack: true, isPlugin: true, ...(g.core ? { core: true } : {}),
          text: fold(`${g.name} ${g.desc} ${g.keys} ${g.pack.name} ${gInfo?.label ?? ''} ${gInfo?.chip ?? ''}`),
          run: () => openGenerator(ed, g),
        };
      }),
      // Path tools, image filters and analyzers from extension plugins; they work on the selection (analyzers also
      // on the page or document when their manifest allows it)
      ...ptools.map((x): Tile => {
        const cat = resolvePluginCategory(x, ICONS);
        const group = cat?.id ?? 'pack';
        const gInfo = groupById.get(group);
        return {
          key: x.id, group, name: x.name, desc: x.desc ? `${x.desc} (${x.pack.name})` : x.pack.name, icon: x.icon, png: x.manifest.iconImage,
          isNew: false, fromPack: true, isPlugin: true,
          text: fold(`${x.name} ${x.desc} ${x.keys} ${x.pack.name} ${gInfo?.label ?? ''} ${gInfo?.chip ?? ''}`),
          run: () => {
            const need = toolNeeds(ed, x);
            if (need) {
              hint(ed, need);
              return false;
            }
            void (x.type === 'analyzer' ? openAnalyzer(ed, x) : openPluginTool(ed, x));
          },
        };
      }),
      ...packTemplates().map((p): Tile => ({
        key: `pack:${p.key}`, group: 'pack', name: p.info.title, desc: p.info.description ? `${p.info.description} (${p.pack})` : p.pack,
        img: p.info.preview, icon: 'template', isNew: false, fromPack: true,
        text: fold(`${p.info.title} ${p.info.description ?? ''} ${p.pack}`),
        run: () => startFromTemplate(ed, p.json),
      })),
      ...(manage
        ? [{
            key: 'packs', group: 'pack', name: t('Erweiterungen verwalten'),
            desc: t('Pakete mit Vorlagen, Materialien, Gerätevorlagen und Motiven installieren oder entfernen.'),
            icon: 'packs', isNew: false, fromPack: true,
            text: fold(`${t('Erweiterungen verwalten')} Erweiterungen Pakete extensions packs Katalog catalog`), run: () => manage.run(),
          }]
        : []),
    ];
    return [...tools, ...packTiles];
  };
  let all: Tile[] = buildPackState();
  toolboxTiles = () => all;
  /** Workspace filter: plugins the user installed always show, the app's own tools and core generators follow the workspace */
  const shown = (x: Tile) => (x.fromPack && !x.core) || isVisible(x.key);

  const search = h('input', { type: 'search', class: 'apps-search', placeholder: t('Werkzeuge suchen …'), 'aria-label': t('Werkzeuge suchen') }) as HTMLInputElement;
  searchBox = search;
  const chips = h('div', { class: 'apps-chips' });
  const list = h('div', { class: 'apps-list' });
  // Switch between tiles and the compact list; the choice is remembered
  const viewBtn = (view: View, icon: string, label: string) =>
    h('button', {
      class: 'apps-viewbtn', 'data-view': view, icon, title: label, 'aria-label': label,
      onclick: () => {
        if (st.view === view) return;
        st.view = view;
        save(st);
        render();
      },
    });
  const viewSwitch = h('div', { class: 'apps-view', role: 'group', 'aria-label': t('Ansicht') },
    viewBtn('tiles', 'viewTiles', t('Kacheln')),
    viewBtn('list', 'viewList', t('Liste')),
  );
  body.append(h('div', { class: 'apps-top' }, h('div', { class: 'apps-row' }, h('label', { class: 'apps-searchbox' }, h('span', { class: 'apps-sicon', icon: 'search' }), search), viewSwitch), chips), list);

  const use = (tile: Tile) => {
    if (tile.run() === false) return;
    st.recent = pushRecent(st.recent, tile.key);
    if (!st.used.includes(tile.key)) st.used.push(tile.key);
    save(st);
    refreshTop(tile, false);
  };

  const toggleFav = (tile: Tile) => {
    st.favs = st.favs.includes(tile.key) ? st.favs.filter((x) => x !== tile.key) : [...st.favs, tile.key];
    save(st);
    refreshTop(tile, true);
  };

  /**
   * Nach Benutzen oder Favorit nicht die ganze Liste neu aufbauen (Issue #264): Der Browser verschiebt sonst den
   * Bildlauf. Nur die Abschnitte oben (Favoriten, zuletzt benutzt) erneuern und die Kacheln dieses Werkzeugs anpassen:
   * nach dem Benutzen nur „NEU“ entfernen, beim Favorit die Kachel neu zeichnen (Stern).
   */
  const refreshTop = (tile: Tile, retile: boolean) => {
    list.querySelectorAll('[data-top]').forEach((el) => el.remove());
    if (!search.value.trim()) list.prepend(...topSections());
    list.querySelectorAll<HTMLElement>('.app-tile').forEach((el) => {
      if (el.dataset.key !== tile.key || el.closest('[data-top]')) return;
      if (retile) el.replaceWith(tileEl(tile));
      else el.querySelector('.app-new')?.remove();
    });
  };

  const tileEl = (tile: Tile) => {
    const fav = st.favs.includes(tile.key);
    const isNew = tile.isNew && !st.used.includes(tile.key);
    const pluginBadge = tile.isPlugin ? h('span', { class: 'app-plugin', icon: 'packs', 'aria-hidden': 'true' }) : null;
    const badges = [isNew ? h('span', { class: 'app-new' }, t('NEU')) : null, fav ? h('span', { class: 'app-fav', icon: 'star' }) : null];
    const rows = st.view === 'list';
    const hidden = !shown(tile);
    return h('button', {
      class: `app-tile${hidden ? ' app-hidden' : ''}`, 'data-g': tile.group, 'data-key': tile.key,
      title: `${tile.name}\n${tile.desc}\n${hidden ? `${t('Im aktuellen Arbeitsbereich ausgeblendet')}\n` : ''}${fav ? t('Rechtsklick: aus den Favoriten entfernen') : t('Rechtsklick: zu den Favoriten')}`,
      onclick: () => use(tile),
      oncontextmenu: (e: MouseEvent) => {
        e.preventDefault();
        toggleFav(tile);
      },
    },
      h('span', { class: `app-art${tile.img ? ' img' : ''}` },
        tile.img
          ? h('img', { src: svgUrl(tile.img), alt: '' })
          : tile.png
            ? h('img', { class: 'app-png', src: tile.png, alt: '', draggable: 'false' })
            : h('span', { class: 'app-icon', icon: tile.icon ?? '' }),
        ...(rows ? [] : [...badges, pluginBadge]),
      ),
      h('span', { class: 'app-name' }, tile.name),
      // In the list the plugin icon, star and NEU sit at the end of the row instead of on the icon
      ...(rows ? [pluginBadge, ...badges] : []),
    );
  };

  const activeFilter = (): Group | '' => {
    if (!st.filter || st.filter === 'pack') return st.filter;
    return groups.some((g) => g.id === st.filter) ? st.filter : '';
  };

  const renderChips = () => {
    const cur = activeFilter();
    const chip = (id: Group | '', label: string) =>
      h('button', {
        class: `apps-chip${cur === id ? ' on' : ''}`,
        onclick: () => {
          st.filter = id;
          save(st);
          render();
        },
      }, label);
    const used = new Set(all.filter(shown).map((x) => x.group));
    chips.replaceChildren(chip('', t('Alle|Werkzeugkasten')), ...groups.filter((g) => g.id === cur || used.has(g.id) || (g.id === 'pack' && all.some((x) => x.fromPack && shown(x)))).map((g) => chip(g.id, g.chip)));
  };

  const section = (id: Section, label: string, icon: string, items: Tile[], collapsible = true) => {
    const closed = collapsible && st.collapsed.includes(id);
    const head = h('button', {
      class: 'apps-head',
      'aria-expanded': String(!closed),
      onclick: () => {
        if (!collapsible) return;
        st.collapsed = closed ? st.collapsed.filter((x) => x !== id) : [...st.collapsed, id];
        save(st);
        render();
      },
    },
      h('span', { class: 'apps-gicon', 'data-g': id, icon }),
      h('span', { class: 'apps-gname' }, label),
      h('span', { class: 'apps-count' }, String(items.length)),
      collapsible ? h('span', { class: 'apps-chev', icon: closed ? 'chevdown' : 'chevup' }) : null,
    );
    return h('section', { class: 'apps-sec' }, head, closed ? null : h('div', { class: 'apps-grid' }, ...items.map(tileEl)));
  };

  const filtered = (withHidden = false) => {
    const f = activeFilter();
    const pool = withHidden ? all : all.filter(shown);
    if (!f) return pool;
    if (f === 'pack') return pool.filter((x) => x.fromPack);
    return pool.filter((x) => x.group === f);
  };
  const byKey = (keys: string[]) => keys.map((k) => all.find((x) => x.key === k)).filter((x): x is Tile => !!x);

  /** Suche: Werkzeuge über apps.ts (beide Sprachen, Schlagwörter), Plugins, Vorlagen und „Verwalten“ über ihren Text */
  const hits = (q: string) => {
    const words = fold(q).split(/\s+/).filter(Boolean);
    // The search also finds tools the workspace hides (they are marked)
    const inFilter = filtered(true);
    const toolHits = searchApps(appList().filter((a) => inFilter.some((x) => !x.fromPack && x.key === a.id)), q).map(
      (a) => inFilter.find((x) => !x.fromPack && x.key === a.id)!,
    );
    const packHits = inFilter.filter((x) => x.fromPack && words.every((w) => x.text.includes(w)));
    return [...toolHits, ...packHits];
  };

  /** Favoriten und zuletzt benutzt (nur ohne Filter), mit data-top markiert für refreshTop */
  const topSections = () => {
    const top: HTMLElement[] = [];
    if (!activeFilter()) {
      const favs = byKey(st.favs);
      const recent = byKey(st.recent).filter((x) => !st.favs.includes(x.key)).slice(0, 3);
      if (favs.length) top.push(section('fav', t('Favoriten'), 'star', favs));
      if (recent.length) top.push(section('recent', t('Zuletzt benutzt'), 'undo', recent));
    }
    top.forEach((el) => (el.dataset.top = ''));
    return top;
  };

  const render = () => {
    renderChips();
    list.classList.toggle('rows', st.view === 'list');
    viewSwitch.querySelectorAll<HTMLElement>('.apps-viewbtn').forEach((b) => {
      const on = b.dataset.view === st.view;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    const q = search.value.trim();
    if (q) {
      const found = hits(q);
      list.replaceChildren(
        h('div', { class: 'apps-hits' }, found.length ? tn('{n} Treffer|eins', '{n} Treffer', found.length) : t('Nichts gefunden. Andere Wörter versuchen oder den Filter auf „Alle“ stellen.')),
        h('div', { class: 'apps-grid' }, ...found.map(tileEl)),
      );
      return;
    }
    const f = activeFilter();
    const visible = filtered();
    const showGroups = !f || f === 'pack' ? groups : groups.filter((g) => g.id === f);
    const collapsible = !f || f === 'pack';
    list.replaceChildren(
      ...topSections(),
      ...showGroups
        .map((g) => ({ g, items: visible.filter((x) => x.group === g.id) }))
        .filter(({ items }) => items.length)
        .map(({ g, items }) => section(g.id, g.label, g.icon, items, collapsible)),
    );
  };

  // Tastatur: Pfeil runter aus der Suche zur ersten Kachel, Pfeile wandern durch die Kacheln
  const tilesShown = () => [...list.querySelectorAll<HTMLElement>('.app-tile')];
  search.addEventListener('input', render);
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && search.value) {
      e.stopPropagation();
      search.value = '';
      render();
    } else if (e.key === 'Enter') {
      if (search.value.trim()) tilesShown()[0]?.click();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      tilesShown()[0]?.focus();
    }
  });
  list.addEventListener('keydown', (e) => {
    const els = tilesShown();
    const i = els.indexOf(document.activeElement as HTMLElement);
    if (i < 0 || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    let next: HTMLElement | undefined;
    if (e.key === 'ArrowLeft') next = els[i - 1];
    else if (e.key === 'ArrowRight') next = els[i + 1];
    else {
      // Kachel in der Zeile darüber bzw. darunter, möglichst in derselben Spalte
      const cur = els[i].getBoundingClientRect();
      const down = e.key === 'ArrowDown';
      const boxes = els.map((el) => ({ el, r: el.getBoundingClientRect() }));
      const cand = boxes.filter(({ r }) => (down ? r.top > cur.bottom - 2 : r.bottom < cur.top + 2));
      if (cand.length) {
        const rowTop = down ? Math.min(...cand.map(({ r }) => r.top)) : Math.max(...cand.map(({ r }) => r.top));
        next = cand
          .filter(({ r }) => Math.abs(r.top - rowTop) < 2)
          .sort((a, b) => Math.abs(a.r.left - cur.left) - Math.abs(b.r.left - cur.left))[0]?.el;
      } else if (!down) search.focus();
    }
    next?.focus();
  });

  render();
  // Vorlagen aus Erweiterungen kommen nach, sobald die Pakete gelesen sind
  const refreshPacks = () => {
    all = buildPackState();
    render();
  };
  onPacksChanged(refreshPacks);
  void ensurePacks().then(refreshPacks);
  // Another workspace: its own toolbox state (favorites, filter, view) and its own set of tools
  onWorkspaceChange(() => {
    Object.assign(st, load());
    render();
  });

  // Bestehende Nutzer: einmal auf das neue Fenster hinweisen (es startet bei ihnen ausgeblendet)
  setTimeout(() => {
    if (isNewWindow('apps')) hint(ed, t('Neu: der Werkzeugkasten mit allen Generatoren und Werkzeugen. Einblenden über Fenster → Werkzeugkasten oder den Knopf in der Werkzeugleiste.'));
  }, 1500);
}
