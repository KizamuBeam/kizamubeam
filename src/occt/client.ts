// Shared client facade for the lazy-loaded OpenCascade (occt-wasm) Web Worker.
// Uses one persistent worker in Browser / Tauri WebView and direct kernel calls in Node.js.
import type { StepExportRequest, StepExportResult, StepProgressCallback, StepProgressStage } from '../export3d/stepCore';
import type { StepImportProgressCallback, StepImportProgressStage } from '../import3d/stepAnalyze';
import type { ImportedFlatModel } from '../import3d/types';
import type { OcctWorkerRequest, OcctWorkerResponse } from './worker';

let worker: Worker | null = null;
let nextId = 1;

const pending = new Map<
  number,
  {
    resolve: (res: unknown) => void;
    reject: (err: Error) => void;
    onProgress?: (stage: StepProgressStage | StepImportProgressStage, current: number, total: number) => void;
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
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.addEventListener('message', (ev: MessageEvent<OcctWorkerResponse>) => {
      const msg = ev.data;
      const entry = pending.get(msg.id);
      if (!entry) return;
      if (msg.type === 'progress') {
        entry.onProgress?.(msg.stage, msg.current, msg.total);
      } else if (msg.type === 'exportStepDone') {
        pending.delete(msg.id);
        entry.resolve({ files: msg.files, notes: msg.notes } satisfies StepExportResult);
      } else if (msg.type === 'importStepDone') {
        pending.delete(msg.id);
        entry.resolve(msg.model);
      } else if (msg.type === 'error') {
        pending.delete(msg.id);
        entry.reject(new Error(msg.message));
      }
    });
    worker.addEventListener('error', (ev) => {
      resetWorker(new Error(ev.message || 'OpenCascade-Worker abgestürzt'));
    });
  }
  return worker;
}

function disposeKernel(kernel: { releaseAll(): void }) {
  const disposeSym = (Symbol as unknown as { dispose?: symbol }).dispose;
  if (disposeSym) (kernel as unknown as Record<symbol, () => void>)[disposeSym]?.();
  else kernel.releaseAll();
}

/** Export parts as STEP using the shared OCCT worker (or direct kernel in Node) */
export async function runExportStep(req: StepExportRequest, onProgress?: StepProgressCallback): Promise<StepExportResult> {
  if (typeof Worker === 'undefined') {
    onProgress?.('loading', 0, 1);
    const [{ OcctKernel }, { exportStepWithKernel }] = await Promise.all([import('occt-wasm'), import('../export3d/stepCore')]);
    const kernel = await OcctKernel.init();
    try {
      return exportStepWithKernel(kernel, req, onProgress);
    } finally {
      disposeKernel(kernel);
    }
  }

  const w = ensureWorker();
  const id = nextId++;
  return new Promise<StepExportResult>((resolve, reject) => {
    pending.set(id, {
      resolve: (r) => resolve(r as StepExportResult),
      reject,
      onProgress: onProgress ? (s, c, t) => onProgress(s as StepProgressStage, c, t) : undefined,
    });
    w.postMessage({ id, kind: 'exportStep', req } satisfies OcctWorkerRequest);
  });
}

/** Parse and analyze a STEP file into flat parts using the shared OCCT worker (or direct kernel in Node) */
export async function runImportStep(
  stepText: string,
  sourceName: string,
  onProgress?: StepImportProgressCallback,
): Promise<ImportedFlatModel> {
  if (typeof Worker === 'undefined') {
    onProgress?.('loading', 0, 1);
    const [{ OcctKernel }, { analyzeStepWithKernel }] = await Promise.all([import('occt-wasm'), import('../import3d/stepAnalyze')]);
    const kernel = await OcctKernel.init();
    try {
      return analyzeStepWithKernel(kernel, stepText, sourceName, onProgress);
    } finally {
      disposeKernel(kernel);
    }
  }

  const w = ensureWorker();
  const id = nextId++;
  return new Promise<ImportedFlatModel>((resolve, reject) => {
    pending.set(id, {
      resolve: (r) => resolve(r as ImportedFlatModel),
      reject,
      onProgress: onProgress ? (s, c, t) => onProgress(s as StepImportProgressStage, c, t) : undefined,
    });
    w.postMessage({ id, kind: 'importStep', stepText, sourceName } satisfies OcctWorkerRequest);
  });
}

/** Terminate the shared OCCT background worker if running */
export function disposeOcctWorker() {
  resetWorker();
}
