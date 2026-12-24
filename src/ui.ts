// Oberfläche: Menü, Leisten, Panels, Palette, Statusleiste.
// The code lives in src/ui/ (theme, commands, help, build, menu, bars, pathDialogs, layers, imageDialogs, palette,
// textEditor); this file re-exports buildUI and isDark so './ui' keeps working.
export { isDark } from './ui/theme';
export { buildUI } from './ui/build';
