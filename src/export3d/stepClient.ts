// Client facade for STEP export: delegates to the shared lazy-loaded OCCT worker (src/occt/client.ts).
import type { StepExportRequest, StepExportResult, StepProgressCallback } from './stepCore';
import { disposeOcctWorker, runExportStep } from '../occt/client';

/** Export parts as STEP (off main thread in browser/Tauri via Web Worker, directly in Node) */
export function exportStep(req: StepExportRequest, onProgress?: StepProgressCallback): Promise<StepExportResult> {
  return runExportStep(req, onProgress);
}

/** Terminate the background STEP worker if running */
export function disposeStepWorker() {
  disposeOcctWorker();
}
