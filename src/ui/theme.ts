// Light/dark theme.
import { Editor } from '../editor';
import { Obj } from '../model';
import { openBarcodeDialog } from '../barcodeDialog';
import { openQrDialog } from '../qrDialog';

// ======================================================================

// ---------- Design (hell/dunkel) ----------

type ThemeMode = 'system' | 'light' | 'dark';
const THEME_KEY = 'kizamubeam.theme';
export let themeMode: ThemeMode = 'system';
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
export const themeListeners = new Set<() => void>();

/** QR-Code oder Strichcode im passenden Dialog bearbeiten */
export function editBarcode(ed: Editor, o: Obj) {
  if (o.shape.kind === 'barcode' && o.shape.type !== 'qr') openBarcodeDialog(ed, o);
  else openQrDialog(ed, o);
}

export function isDark() {
  return themeMode === 'dark' || (themeMode === 'system' && darkQuery.matches);
}

export function applyTheme(ed: Editor, mode: ThemeMode) {
  themeMode = mode;
  const root = document.documentElement;
  if (mode === 'system') delete root.dataset.theme;
  else root.dataset.theme = mode;
  try {
    localStorage.setItem(THEME_KEY, mode);
  } catch {
    /* Speicher nicht verfügbar */
  }
  ed.setDark(isDark());
  themeListeners.forEach((f) => f());
}

export function initTheme(ed: Editor) {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(THEME_KEY);
  } catch {
    saved = null;
  }
  applyTheme(ed, saved === 'light' || saved === 'dark' ? saved : 'system');
  darkQuery.addEventListener('change', () => themeMode === 'system' && applyTheme(ed, 'system'));
}
