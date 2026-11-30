// Dedicated ES module Web Worker for OpenCascade (occt-wasm) STEP export.
// Loads the ~4.5 MB brotli / ~22 MB WASM kernel lazily on the first STEP export so app startup stays fast.
import { OcctKernel } from 'occt-wasm';
import occtWasmUrl from 'occt-wasm/dist/occt-wasm.wasm?url';
import createOcctModule from 'occt-wasm/dist/occt-wasm.js';
import { exportStepWithKernel, StepExportRequest, StepProgressStage } from './stepCore';

interface WorkerRequest {
  id: number;
  req: StepExportRequest;
}

type WorkerResponse =
  | { id: number; type: 'progress'; stage: StepProgressStage; current: number; total: number }
  | { id: number; type: 'done'; files: { name: string; bytes: Uint8Array }[]; notes: string[] }
  | { id: number; type: 'error'; message: string };

let kernelPromise: Promise<OcctKernel> | null = null;

function getKernel(): Promise<OcctKernel> {
  if (!kernelPromise) {
    kernelPromise = OcctKernel.init({
      createModule: createOcctModule as unknown as (options: Record<string, unknown>) => Promise<unknown>,
      wasm: occtWasmUrl,
    }).catch((err) => {
      kernelPromise = null;
      throw err;
    });
  }
  return kernelPromise;
}

self.addEventListener('message', (ev: MessageEvent<WorkerRequest>) => {
  const { id, req } = ev.data;
  void (async () => {
    try {
      const post = (msg: WorkerResponse, transfer?: Transferable[]) => {
        if (transfer?.length) (self as unknown as Worker).postMessage(msg, transfer);
        else (self as unknown as Worker).postMessage(msg);
      };
      if (!kernelPromise) post({ id, type: 'progress', stage: 'loading', current: 0, total: 1 });
      const kernel = await getKernel();
      const result = exportStepWithKernel(kernel, req, (stage, current, total) => {
        post({ id, type: 'progress', stage, current, total });
      });
      const transfer: Transferable[] = result.files.map((f) => f.bytes.buffer);
      post({ id, type: 'done', files: result.files, notes: result.notes }, transfer);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      (self as unknown as Worker).postMessage({ id, type: 'error', message } satisfies WorkerResponse);
    }
  })();
});
