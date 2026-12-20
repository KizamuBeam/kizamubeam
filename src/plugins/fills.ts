// Fill patterns (#639): plugins of type "fill" compute the laser paths of an effect fill. The patterns that come
// with the app are the core fill pack (plugins/core-fills, bundled like the core generators); extensions add more.
// This module lists them for the layer dialog and answers the job (src/effectFill.ts) through the plugin processes,
// with a small cache, because the preview builds the same job again and again.
import { defaultParams, normalizeParams } from '../generators/index';
import type { Params } from '../generators/types';
import { parsePack } from '../packs';
import { setEffectFillSource, type FillPath, type FillRequest } from '../effectFill';
import { t } from '../i18n';
import { pluginTool, type PluginTool } from './tool';
import { pluginTools } from './registry';

export const CORE_FILLS_ID = 'org.kizamubeam.core-fills';

let core: PluginTool[] = [];

/** Register the fill patterns of the core fill pack (pack text in .kzp format); returns their ids */
export function useCoreFills(text: string): string[] {
  const pack = parsePack(text);
  if (pack.id !== CORE_FILLS_ID) throw new Error(`not the core fill pack: ${pack.id}`);
  for (const x of core) x.dispose();
  core = pack.plugins.filter((m) => m.type === 'fill').map((m) => pluginTool(m, { id: pack.id, name: pack.name }));
  return core.map((x) => x.id);
}

/** All fill patterns: the built-in ones first, then those of extensions (an extension cannot replace a built-in one) */
export function fillPatterns(): PluginTool[] {
  const ids = new Set(core.map((x) => x.id));
  return [...core, ...pluginTools().filter((x) => x.type === 'fill' && !ids.has(x.id))];
}

export const getFillPattern = (id: string): PluginTool | undefined => fillPatterns().find((x) => x.id === id);

/** Parameters of a pattern as stored in a layer, completed with its defaults and kept in its ranges */
export const fillParams = (x: PluginTool, raw: Record<string, unknown>): Params => normalizeParams(x, raw, defaultParams(x));

type Answer = { paths: FillPath[] } | { error: string };
const cache = new Map<string, Promise<Answer>>();
const CACHE = 12;

/** Compute a pattern for one fill; same pattern, parameters and input give the cached answer */
export function computeFill(pattern: string, raw: Record<string, unknown>, req: FillRequest): Promise<Answer> {
  const x = getFillPattern(pattern);
  if (!x) return Promise.resolve({ error: t('Das Füllmuster „{id}“ ist nicht installiert.', { id: pattern }) });
  const params = fillParams(x, raw);
  const key = JSON.stringify([x.id, x.manifest.sha256, params, req.interval, req.seed, req.areas]);
  const hit = cache.get(key);
  if (hit) {
    // Most recently used goes to the end
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const run = x.run(params, { fill: req }).then((r): Answer => {
    const bad = r.issues.filter((i) => i.level === 'error');
    if (bad.length || !r.paths) {
      cache.delete(key);
      return { error: bad.map((i) => i.msg).join(' ') || t('Das Füllmuster „{name}“ hat keine Pfade geliefert.', { name: x.name }) };
    }
    return { paths: r.paths };
  });
  cache.set(key, run);
  while (cache.size > CACHE) cache.delete(cache.keys().next().value as string);
  return run;
}

/** Let jobs compute effect fills through the fill patterns (the app calls this once at start) */
export function useFillPatterns() {
  setEffectFillSource((pattern, params, req) => computeFill(pattern, params, req));
}
