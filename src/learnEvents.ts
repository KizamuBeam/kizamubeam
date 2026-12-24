// Steps of the learning path „First engraving“ (learnPath.ts): the features report that they were used. Only a
// notification, nothing waits for it; no DOM, no imports, so laser and dialog modules can call it freely.
export type LearnStep = 'laser' | 'design' | 'layer' | 'preview' | 'frame' | 'start';

const listeners = new Set<(step: LearnStep) => void>();

export function learnEvent(step: LearnStep): void {
  for (const f of listeners) {
    try {
      f(step);
    } catch {
      /* the learning path must never disturb the feature */
    }
  }
}

export function onLearnEvent(f: (step: LearnStep) => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}
