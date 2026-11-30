// Client facade for STEP export: uses a lazy-loaded Web Worker in the browser / Tauri WebView
// and runs occt-wasm directly in Node.js (for headless tests).
import type { StepExportRequest, StepExportResult, StepProgressCallback, StepProgressStage } from './stepCore';

type WorkerResponse =
  | { id: number; type: 'progress'; stage: StepProgressStage; current: number; total: number }
  | { id: number; type: 'done'; files: { name: string; bytes: Uint8Array }[]; notes: string[] }
  | { id: number; type: 'error'; message: string };

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<
  number,
  {
    resolve: (res: StepExportResult) => void;
    reject: (err: Error) => void;
    onProgress?: StepProgressCallback;
  }
>();

function resetWorker(reason?: Error) {
  if (worker) {
    worker.terminate();
    worker = null;
  }
  if (reason) {
    for (const [, p] of pending) p.reject(reason);
    pending.clear();
  }
}

function ensureWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./stepWorker.ts', import.meta.url), { type: 'module' });
    worker.addEventListener('message', (ev: MessageEvent<WorkerResponse>) => {
      const msg = ev.data;
      const entry = pending.get(msg.id);
      if (!entry) return;
      if (msg.type === 'progress') {
        entry.onProgress?.(msg.stage, msg.current, msg.total);
      } else if (msg.type === 'done') {
        pending.delete(msg.id);
        entry.resolve({ files: msg.files, notes: msg.notes });
      } else if (msg.type === 'error') {
        pending.delete(msg.id);
        entry.reject(new Error(msg.message));
      }
    });
    worker.addEventListener('error', (ev) => {
      resetWorker(new Error(ev.message || 'STEP-Export-Worker abgestürzt'));
    });
  }
  return worker;
}

/** Export parts as STEP (off main thread in browser/Tauri via Web Worker, directly in Node) */
export async function exportStep(req: StepExportRequest, onProgress?: StepProgressCallback): Promise<StepExportResult> {
  if (typeof Worker === 'undefined') {
    // Node.js fallback (headless tests)
    onProgress?.('loading', 0, 1);
    const [{ OcctKernel }, { exportStepWithKernel }] = await Promise.all([import('occt-wasm'), import('./stepCore')]);
    const kernel = await OcctKernel.init();
    try {
      return exportStepWithKernel(kernel, req, onProgress);
    } finally {
      const disposeSym = (Symbol as unknown as { dispose?: symbol }).dispose;
      if (disposeSym) (kernel as unknown as Record<symbol, () => void>)[disposeSym]?.();
      else kernel.releaseAll();
    }
  }

  const w = ensureWorker();
  const id = nextId++;
  return new Promise<StepExportResult>((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    w.postMessage({ id, req });
  });
}

/** Terminate the background STEP worker if running */
export function disposeStepWorker() {
  resetWorker();
}
