// Learning path „First engraving“: a small card on the canvas with six steps from connecting the laser to the first
// job. The steps tick themselves off while working (learnEvents.ts, editor and machine events); each has a link to
// its manual page. Shown in the Beginner workspace until closed; Help → Learning path opens it again. After the first
// job it offers to move on to the Decorative or Technical workspace. Progress: „kizamubeam.learnPath“.
import type { Editor } from './editor';
import { h } from './dom';
import { lang, t } from './i18n';
import { machine, isTauri } from './machine';
import { onLearnEvent, type LearnStep } from './learnEvents';
import { activeWorkspace, onWorkspaceChange, switchWorkspace } from './workspaces';

const KEY = 'kizamubeam.learnPath';
const STEPS: readonly LearnStep[] = ['laser', 'design', 'layer', 'preview', 'frame', 'start'];

/** Manual page of each step (manual/docs) */
export const STEP_PAGES: Readonly<Record<LearnStep, string>> = {
  laser: 'getting-started/connect-laser',
  design: 'features/drawing',
  layer: 'features/layers',
  preview: 'getting-started/first-project',
  frame: 'features/machine-control',
  start: 'getting-started/first-project',
};

interface State {
  done: LearnStep[];
  /** Closed by the user; Help → Learning path shows it again */
  closed: boolean;
  /** Shown outside the Beginner workspace because it was opened through the Help menu */
  forced: boolean;
}

function load(): State {
  const st: State = { done: [], closed: false, forced: false };
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (raw && typeof raw === 'object') {
      if (Array.isArray(raw.done)) st.done = STEPS.filter((s) => raw.done.includes(s));
      st.closed = raw.closed === true;
      st.forced = raw.forced === true;
    }
  } catch {
    /* storage not available */
  }
  return st;
}

function save(st: State) {
  try {
    localStorage.setItem(KEY, JSON.stringify(st));
  } catch {
    /* storage not available */
  }
}

const stepText = (s: LearnStep): [string, string] =>
  (<Record<LearnStep, [string, string]>>{
    laser: [t('Laser verbinden'), t('Laser → Laser einrichten führt Schritt für Schritt durch Verbindung und Arbeitsfläche.')],
    design: [t('Form, Text oder Bild'), t('Links ein Rechteck oder Text wählen und auf die Arbeitsfläche ziehen, oder ein Bild mit Ctrl+I importieren.')],
    layer: [t('Material und Layer einstellen'), t('Doppelklick auf den Layer im Fenster „Schnitte / Layer“: Geschwindigkeit, Leistung und Durchgänge, oder ein Material aus der Bibliothek.')],
    preview: [t('Vorschau ansehen'), t('Laser → Vorschau (Alt+P) zeigt, welchen Weg der Laser fährt und wie lange es dauert.')],
    frame: [t('Rahmen fahren'), t('„Rahmen“ im Laser-Fenster fährt den Umriss mit ausgeschaltetem Laser ab, damit das Werkstück richtig liegt.')],
    start: [t('Start'), t('Schutzbrille auf, Deckel zu, dann „Start“ im Laser-Fenster. Den Laser nie unbeaufsichtigt lassen.')],
  })[s];

/** Manual link: in the desktop app the system browser, in the browser a new tab */
export function openManualPage(page: string) {
  if (isTauri()) void import('@tauri-apps/api/core').then((api) => api.invoke('open_manual', { lang, page })).catch(() => {});
  else {
    const prefix = ['de', 'it', 'zh-Hans'].includes(lang) ? `${lang}/` : '';
    window.open(`https://kizamubeam.github.io/kizamubeam/docs/${prefix}${page}`, '_blank', 'noopener');
  }
}

let st = load();
let card: HTMLElement | null = null;
let refresh: () => void = () => {};

/** Help → Learning path */
export function showLearnPath() {
  st.closed = false;
  st.forced = activeWorkspace().base !== 'beginner';
  save(st);
  refresh();
}

export function mountLearnPath(ed: Editor) {
  const stage = document.getElementById('stage');
  if (!stage) return;
  card = h('aside', { class: 'learn-card', 'aria-label': t('Lernpfad „Erste Gravur“') });
  stage.append(card);
  const mark = (s: LearnStep) => {
    if (st.done.includes(s)) return;
    st.done = STEPS.filter((x) => x === s || st.done.includes(x));
    save(st);
    refresh();
  };
  const hasDesign = () => ed.doc.objs.length > 0;
  const check = () => {
    if (machine.connected) mark('laser');
    if (hasDesign()) mark('design');
  };
  refresh = () => {
    if (!card) return;
    const show = !st.closed && (st.forced || activeWorkspace().base === 'beginner');
    card.hidden = !show;
    if (!show) return;
    const next = STEPS.find((s) => !st.done.includes(s));
    const close = () => {
      st.closed = true;
      st.forced = false;
      save(st);
      refresh();
    };
    const head = h('div', { class: 'learn-head' },
      h('span', { class: 'learn-icon', icon: 'learn', 'aria-hidden': 'true' }),
      h('strong', {}, t('Erste Gravur')),
      h('span', { class: 'learn-count' }, `${st.done.length}/${STEPS.length}`),
      h('button', { type: 'button', class: 'learn-close', title: t('Lernpfad schließen (Hilfe → Lernpfad öffnet ihn wieder)'), 'aria-label': t('Schließen'), onclick: close }, '×'));
    if (!next) {
      card.replaceChildren(head,
        h('p', {}, t('Geschafft, dein erster Auftrag läuft! Bereit für mehr Werkzeuge?')),
        h('div', { class: 'learn-next' },
          h('button', { type: 'button', class: 'btn small', onclick: () => { switchWorkspace('deco'); close(); } }, t('Zu „Deko“')),
          h('button', { type: 'button', class: 'btn small', onclick: () => { switchWorkspace('tech'); close(); } }, t('Zu „Technik“')),
          h('button', { type: 'button', class: 'btn small', onclick: close }, t('Hier bleiben'))));
      return;
    }
    card.replaceChildren(head,
      h('ol', { class: 'learn-steps' }, ...STEPS.map((s) => {
        const [title, tip] = stepText(s);
        const done = st.done.includes(s);
        return h('li', { class: `${done ? 'done' : ''}${s === next ? ' next' : ''}`, title: tip },
          h('span', { class: 'learn-mark', 'aria-hidden': 'true' }, done ? '✓' : ''),
          h('span', { class: 'learn-title' }, title),
          s === next ? h('span', { class: 'learn-tip' }, tip) : null,
          h('button', { type: 'button', class: 'learn-help', title: t('Im Handbuch nachlesen'), onclick: () => openManualPage(STEP_PAGES[s]) }, t('Wie geht das?')));
      })));
  };
  onLearnEvent(mark);
  machine.on((e) => { if (e.type === 'connection') check(); });
  ed.on(() => { if (!st.done.includes('design')) check(); });
  onWorkspaceChange(() => {
    if (activeWorkspace().base === 'beginner' && st.forced) st.forced = false;
    refresh();
  });
  check();
  refresh();
}
